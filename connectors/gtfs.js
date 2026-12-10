import { parse } from "csv-parse";
import yauzl from "yauzl";
import { pointLatLon } from "../location.js";

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const WEEKDAY = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export function stationName(value) {
  return String(value ?? "").toLowerCase().normalize("NFD")
    .replace(/\p{M}/gu, "").replaceAll("đ", "d").replaceAll("ß", "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function lineName(value) {
  return stationName(value).replace(/^(?:lines?|tram|metro) | lines?$/g, "");
}

export function lineNames(value) {
  return String(value ?? "").split(/[,;·/&]+/).map(lineName).filter(Boolean);
}

export async function downloadGtfs(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  if (!response.ok || !response.body) throw new Error(`GTFS HTTP ${response.status}`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > MAX_DOWNLOAD_BYTES) throw new Error("GTFS archive exceeds the download limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function activeServices(schedule, exceptions, day) {
  const weekday = WEEKDAY[new Date(`${day}T00:00:00Z`).getUTCDay()];
  const stamp = day.replaceAll("-", "");
  const active = new Set(schedule.filter(row => row[weekday] === "1"
    && row.start_date <= stamp && stamp <= row.end_date).map(row => row.service_id));
  for (const row of exceptions) {
    if (row.date !== stamp) continue;
    if (row.exception_type === "1") active.add(row.service_id);
    if (row.exception_type === "2") active.delete(row.service_id);
  }
  return active;
}

export function gtfsLocation(stop) {
  if (!stop?.stop_lon?.trim() || !stop?.stop_lat?.trim()) return null;
  const location = { type: "Point", coordinates: [Number(stop.stop_lon), Number(stop.stop_lat)] };
  return pointLatLon(location) ? location : null;
}

// Read each selected table once. Filter trips before the large stop_times table.
export async function readGtfs(buffer, days, matchesRoute, { headsign } = {}) {
  const archive = await yauzl.fromBufferPromise(buffer, { autoClose: false });
  try {
    const entries = new Map();
    for await (const entry of archive.eachEntry()) entries.set(entry.fileName, entry);
    async function readTable(name, consume, optional = false) {
      const entry = entries.get(`${name}.txt`);
      if (!entry && optional) return;
      if (!entry) throw new Error(`GTFS archive has no ${name}.txt`);
      const input = await archive.openReadStreamPromise(entry);
      const parser = parse({ bom: true, columns: true, skip_empty_lines: true, trim: true,
        relax_column_count_less: name === "calendar_dates" });
      input.on("error", error => parser.destroy(error));
      try {
        for await (const row of input.pipe(parser)) consume(row);
      } finally {
        input.destroy();
      }
    }
    const routes = new Map();
    await readTable("routes", route => { if (matchesRoute(route)) routes.set(route.route_id, route); });
    const calendar = [], exceptions = [];
    await readTable("calendar", row => calendar.push(row), true);
    await readTable("calendar_dates", row => exceptions.push(row), true);
    const serviceByDay = new Map([...new Set(days)].map(day => [day, activeServices(calendar, exceptions, day)]));
    const relevantServices = new Set([...serviceByDay.values()].flatMap(ids => [...ids]));
    const trips = new Map();
    await readTable("trips", trip => {
      if (routes.has(trip.route_id) && relevantServices.has(trip.service_id)
        && (!headsign || stationName(trip.trip_headsign) === stationName(headsign))) {
        trips.set(trip.trip_id, { ...trip, calls: [] });
      }
    });
    if (trips.size) {
      await readTable("stop_times", row => {
        trips.get(row.trip_id)?.calls.push({ id: row.stop_id, sequence: Number(row.stop_sequence) });
      });
    }
    const stops = new Map();
    await readTable("stops", stop => stops.set(stop.stop_id, stop));
    let feedVersion = null;
    await readTable("feed_info", row => { feedVersion = row.feed_version || null; }, true);
    for (const trip of trips.values()) trip.calls.sort((a, b) => a.sequence - b.sequence);
    return { routes, trips: [...trips.values()], stops, serviceByDay, feedVersion };
  } finally {
    archive.close();
  }
}

export function findGtfsTerminal(feed, serviceDate, headsign) {
  if (feed.routes.size !== 1) return null;
  const services = feed.serviceByDay.get(serviceDate);
  const trips = feed.trips.filter(trip => services?.has(trip.service_id)
    && stationName(trip.trip_headsign) === stationName(headsign));
  if (!trips.length || trips.some(trip => !trip.calls.length)) return null;
  const stopIds = new Set(trips.map(trip => trip.calls.at(-1).id));
  if (stopIds.size !== 1) return null;
  const stopId = stopIds.values().next().value;
  const stop = feed.stops.get(stopId);
  const location = gtfsLocation(stop);
  return location && { routeId: trips[0].route_id, serviceDate, headsign, stopId,
    stopName: stop.stop_name, feedVersion: feed.feedVersion, tripCount: trips.length, location };
}
