import { describeOpening } from "./projectOpenings.js";
import { stationName, lineName, lineNames } from "../connectors/gtfs.js";

const fields = ["line", "start", "end"];
const identity = (key, date) => JSON.stringify([key, date]);
const missing = value => value == null || (typeof value === "string" && !value.trim());
const SAN_SEBASTIAN_NAMES = new Set(["donostia", "san sebastian", "donostia san sebastian", "san sebastian donostia"]);

export function projectCity(city) {
  const name = stationName(city);
  return SAN_SEBASTIAN_NAMES.has(name) ? "san sebastian" : name;
}

export const cityDate = (city, date) => city && date ? identity(projectCity(city), date) : null;

function namedSegment(project, candidate) {
  const name = stationName(project.name);
  if (name && name === stationName(candidate.name)) return candidate;
  // A combined source row can support a manually split project when the
  // existing name identifies both its line and its destination independently.
  const lines = lineNames(candidate.metadata.line);
  const destinations = candidate.metadata.end?.split(/\s*\/\s*/);
  if (lines.length < 2 || !destinations || destinations.length < 2) return null;
  const displayedLine = project.line || project.name?.match(/^(?:Line|Tram)\s+([^\s]+)\s+to\b/i)?.[1];
  const selectedLine = lineName(displayedLine);
  if (!lines.includes(selectedLine)) return null;
  const ends = destinations.filter(end => project.end ? stationName(project.end) === stationName(end)
    : name.endsWith(` to ${stationName(end)}`));
  if (ends.length !== 1) return null;
  const metadata = { ...candidate.metadata, line: project.line || `Line ${displayedLine}`, end: ends[0] };
  if (metadata.start?.includes("/")) delete metadata.start;
  return { ...candidate, metadata };
}

function normalizedField(field, value) {
  return field === "line" ? lineNames(value).sort().join("/") : stationName(value);
}

export function planMetadataBackfill(projects, openings) {
  const byKey = new Map(), byCity = new Map(), groupSizes = new Map();
  for (const project of projects) {
    const group = cityDate(project.reference || project.city, project.prefix);
    if (group) groupSizes.set(group, (groupSizes.get(group) ?? 0) + 1);
  }
  for (const opening of openings) {
    if (opening.isClosure) continue;
    const details = describeOpening(opening);
    if (!details) continue;
    for (const [index, key] of [[byKey, identity(details.key, opening.date)], [byCity, cityDate(opening.city, opening.date)]]) {
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(details);
    }
  }

  const updates = [];
  for (const project of projects) {
    if (fields.every(field => !missing(project[field]))) continue;
    const group = cityDate(project.reference || project.city, project.prefix);
    const exact = byKey.get(identity(project.key, project.prefix));
    const cityCandidates = byCity.get(group) ?? [];
    const compatible = ({ country, type }) => (!project.country || project.country === country)
      && (!project.type || project.type === type);
    let matching = (exact ?? []).filter(compatible);
    if (!exact) {
      const sameName = cityCandidates.map(candidate => namedSegment(project, candidate)).filter(Boolean);
      matching = sameName.filter(compatible);
      if (!sameName.length && groupSizes.get(group) === 1) {
        const sameCity = cityCandidates.filter(compatible);
        const identities = new Set(sameCity.map(({ metadata }) =>
          fields.map(field => normalizedField(field, metadata[field])).join("|")));
        if (identities.size === 1) matching = sameCity;
      }
    }
    if (!matching.length) continue;

    const metadata = {};
    let conflict = false;
    for (const field of fields) {
      const values = new Map(matching.map(candidate => candidate.metadata[field]).filter(Boolean)
        .map(value => [normalizedField(field, value), value]));
      if (values.size > 1 || (!missing(project[field]) && values.size && !values.has(normalizedField(field, project[field])))) {
        conflict = true;
        break;
      }
      if (values.size === 1) metadata[field] = values.values().next().value;
    }
    if (conflict) continue;

    const additions = Object.fromEntries(fields.filter(field => missing(project[field]) && metadata[field])
      .map(field => [field, metadata[field]]));
    if (!Object.keys(additions).length) continue;
    updates.push({
      updateOne: {
        filter: {
          _id: project._id, list: "projects", key: project.key, prefix: project.prefix,
          country: project.country ?? null, type: project.type ?? null,
          name: project.name ?? null, city: project.city ?? null, reference: project.reference ?? null,
          ...Object.fromEntries(fields.map(field => [field, project[field] ?? null])),
        },
        update: { $set: additions },
        upsert: false,
      },
    });
  }
  return updates;
}

export async function planCachedMetadataBackfill(db) {
  const [projects, cache] = await Promise.all([
    db.collection("entities").find({ list: "projects" }, {
      projection: { key: 1, name: 1, prefix: 1, reference: 1, city: 1, country: 1, type: 1, line: 1, start: 1, end: 1 },
    }).toArray(),
    db.collection("data_source_cache").find(
      { source: "urbanrail", "response.openings.0": { $exists: true } },
      { projection: { "response.openings": 1 } },
    ).toArray(),
  ]);
  return planMetadataBackfill(projects, cache.flatMap(entry => entry.response.openings));
}
