import { connectToMongo } from "../database.js";
import { pointLatLon } from "../location.js";
import { ENTITY_MODIFIED_FIELDS } from "../entity-dates.js";
import { downloadGtfs, findGtfsTerminal, gtfsLocation, lineName, lineNames, readGtfs, stationName } from "../connectors/gtfs.js";

// Fixed operator feeds. Historical snapshots in route.source.export can expire.
const NETWORKS = [
  { city: "Zagreb", country: "HR", url: "https://www.zet.hr/gtfs-scheduled/latest" },
  { city: "Kraków", country: "PL", url: "https://gtfs.ztp.krakow.pl/GTFS_KRK_T.zip" },
  { city: "Daugavpils", country: "LV", url: "https://satiksme.daugavpils.lv/saraksti/GTFS.zip" },
  { city: "Arad", country: "RO", url: "https://external.gtfs.ro/cities/ro-arad.zip" },
  { city: "Oradea", country: "RO", url: "https://external.gtfs.ro/oradea/ORADEA.zip" },
  { city: "Bucharest", country: "RO", url: "https://gtfs.tpbi.ro/regional/BUCHAREST-REGION.zip" },
  { city: "Naples", country: "IT", url: "https://www.anm.it/google/google-transit.zip" },
  { city: "St. Louis", country: "US", url: "https://metrostlouis.org/Transit/google_transit.zip" },
  { city: "Helsinki", country: "FI", url: "https://infopalvelut.storage.hsldev.com/gtfs/hsl.zip" },
  { city: "New York", country: "US", url: "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip" },
  { city: "Portland", country: "US", url: "https://developer.trimet.org/schedule/gtfs.zip" },
];
const ROUTE_TYPES = {
  tram: ["0", "900", "901", "902"], "light-rail": ["0", "900", "901", "902", "5"],
  metro: ["1", "400", "401", "402"], suburban: ["2", "100", "109"],
  monorail: ["12", "405"], "people-mover": ["12", "405", "6", "7"],
};

function routeMatches(project, route) {
  return ROUTE_TYPES[project.type]?.includes(route.route_type)
    && lineNames(project.line).some(line => [lineName(route.route_short_name), lineName(route.route_long_name)].includes(line));
}

function callsAtStation(trip, stops, name) {
  return trip.calls.map(call => stops.get(call.id)).filter(stop =>
    stationName(stop?.stop_name) === name || stationName(stops.get(stop?.parent_station)?.stop_name) === name
  );
}

function singleStation(matches, stops) {
  const byId = new Map(matches.map(stop => [stop.stop_id, stop]));
  if (byId.size === 1) return byId.values().next().value;
  const parents = new Set(matches.map(stop => stop.parent_station || stop.stop_id));
  return parents.size === 1 ? stops.get(parents.values().next().value) : null;
}

export function matchProjectPin(project, feed, today) {
  const start = stationName(project.start);
  const end = stationName(project.end);
  if (!end) return null;
  const matchingRoutes = new Map([...feed.routes].filter(([, route]) => routeMatches(project, route)));
  const routeTrips = feed.trips.filter(trip => matchingRoutes.has(trip.route_id));
  const openingServices = feed.serviceByDay.get(project.prefix);
  const openingTrips = routeTrips.filter(trip => openingServices?.has(trip.service_id));
  const evidenceDate = openingTrips.length ? project.prefix : today;
  const services = feed.serviceByDay.get(evidenceDate);
  const trips = routeTrips.filter(trip => services?.has(trip.service_id)
    && (!start || callsAtStation(trip, feed.stops, start).length));
  const matches = evidenceDate === project.prefix || start
    ? trips.flatMap(trip => callsAtStation(trip, feed.stops, end)) : [];
  const stop = singleStation(matches, feed.stops);
  const location = gtfsLocation(stop);
  if (location) {
    return { location, stopId: stop.stop_id, stopName: stop.stop_name,
      serviceDate: evidenceDate, feedVersion: feed.feedVersion, match: "station-name" };
  }
  if (matches.length || !openingTrips.length) return null;
  // Headsigns can use an area name rather than the station name. Only infer
  // the terminal from trips actually scheduled on the project's opening date.
  const terminal = findGtfsTerminal({ ...feed, routes: matchingRoutes, trips }, project.prefix, project.end);
  if (!terminal) return null;
  const { routeId, stopId, stopName, serviceDate, feedVersion } = terminal;
  return { location: terminal.location, routeId, stopId, stopName, serviceDate, feedVersion, match: "opening-day-headsign" };
}

function openingDate(value, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "") || value > today) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// This stage only writes coordinates to existing coordinate-free projects.
// A failed or delayed feed leaves its projects eligible on the next run.
export async function runProjectPins({ dryRun = true, pendingOnly = false, today = new Date().toISOString().slice(0, 10),
  db, download = downloadGtfs, metadataUpdates = [] } = {}) {
  if (!dryRun && metadataUpdates.length) throw new Error("Apply metadata before writing pins");
  db ??= await connectToMongo();
  const entities = db.collection("entities");
  const filter = { list: "projects", location: null };
  if (pendingOnly) filter.pinPending = true;
  const savedProjects = await entities.find(filter, { projection: {
    key: 1, prefix: 1, country: 1, reference: 1, city: 1, type: 1, line: 1, start: 1, end: 1,
  } }).toArray();
  const proposedMetadata = new Map(metadataUpdates.map(({ updateOne }) =>
    [String(updateOne.filter._id), updateOne.update.$set]));
  const projects = savedProjects.map(project => ({ ...project, ...proposedMetadata.get(String(project._id)) }));
  const eligible = projects.filter(project => stationName(project.end) && openingDate(project.prefix, today));
  const candidates = [];
  const networks = [];
  for (const network of NETWORKS) {
    const matching = eligible.filter(project => project.country === network.country
      && stationName(project.reference || project.city) === stationName(network.city));
    const ready = matching.filter(project => ROUTE_TYPES[project.type] && lineNames(project.line).length);
    const status = { city: network.city, eligible: matching.length, ready: ready.length, matched: 0 };
    networks.push(status);
    if (!ready.length) continue;
    try {
      const feed = await readGtfs(await download(network.url), [today, ...ready.map(project => project.prefix)],
        route => ready.some(project => routeMatches(project, route)));
      for (const project of ready) {
        const pin = matchProjectPin(project, feed, today);
        if (!pin) continue;
        const { location, ...evidence } = pin;
        candidates.push({ project, location, locationSource: { type: "operator-gtfs", url: network.url, ...evidence } });
        status.matched++;
      }
    } catch (error) {
      status.error = error.message;
    }
  }
  const result = !dryRun && candidates.length ? await entities.bulkWrite(candidates.map(({ project, location, locationSource }) => ({
    updateOne: {
      filter: { _id: project._id, list: "projects", location: null, key: project.key,
        prefix: project.prefix, country: project.country, type: project.type, line: project.line,
        start: project.start ?? null, end: project.end, city: project.city ?? null, reference: project.reference ?? null },
      update: { $set: { location, locationSource }, $unset: { pinPending: "" }, $currentDate: ENTITY_MODIFIED_FIELDS },
      upsert: false,
    },
  })), { ordered: false }) : null;
  return {
    dryRun, missing: projects.length, eligible: eligible.length,
    feedCoverage: networks.reduce((sum, network) => sum + network.eligible, 0),
    matched: candidates.length, modified: result?.modifiedCount ?? 0, networks,
    candidates: candidates.map(({ project, ...pin }) => ({ key: project.key, end: project.end, ...pin })),
  };
}
