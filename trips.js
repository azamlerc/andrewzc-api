import { cityKeyToDisplayName, simplify } from "./utils.js";

export function isCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

export async function findTripForVisitDate(pages, dateVisited) {
  if (!isCalendarDate(dateVisited)) return null;

  const candidates = await pages.find({
    tags: "roadtrip", startDate: { $lte: dateVisited }, endDate: { $gte: dateVisited },
  }, { projection: { _id: 0, key: 1, startDate: 1, endDate: 1 } }).toArray();
  const matches = candidates.filter(({ startDate, endDate }) =>
    isCalendarDate(startDate) && isCalendarDate(endDate)
    && startDate <= dateVisited && dateVisited <= endDate
  );
  return matches.length === 1 && typeof matches[0].key === "string" && matches[0].key.trim()
    ? matches[0].key : null;
}

function strings(value) {
  return Array.isArray(value)
    ? [...new Set(value.filter(item => typeof item === "string").map(item => item.trim()).filter(Boolean))]
    : [];
}

// Each criterion contributes to a union; list arrays contain entity keys.
export function tripCriteriaClauses(criteria, storedCities = []) {
  if (!criteria || typeof criteria !== "object" || Array.isArray(criteria)) return [];
  const clauses = [];
  const countries = strings(criteria.countries).map(code => code.toUpperCase());
  if (countries.length) {
    clauses.push({ country: { $in: countries } }, { countries: { $in: countries } });
  }
  const cityKeys = strings(criteria.cities);
  const normalizedKeys = new Set(cityKeys.map(simplify));
  // Resolve keys such as "durres" to every matching stored spelling ("Durrës").
  // Keep exact-name fallbacks for cities that have no entities yet.
  const cities = [...new Set([
    ...cityKeys.map(cityKeyToDisplayName).filter(Boolean),
    ...strings(storedCities).filter(city => normalizedKeys.has(simplify(city))),
  ])];
  if (cities.length) clauses.push({ city: { $in: cities } });
  if (criteria.lists && typeof criteria.lists === "object" && !Array.isArray(criteria.lists)) {
    for (const [list, selection] of Object.entries(criteria.lists)) {
      if (selection === true) {
        clauses.push({ list });
      } else {
        const keys = strings(selection);
        if (keys.length) clauses.push({ list, key: { $in: keys } });
      }
    }
  }
  return clauses;
}

export function buildTripEntityFilter(key, page, storedCities = []) {
  const included = tripCriteriaClauses(page?.include, storedCities);
  const tagged = { trips: key };
  // Empty criteria must never become an unrestricted query.
  if (!included.length) return tagged;
  const excluded = tripCriteriaClauses(page?.exclude, storedCities);
  const criteria = { $or: included };
  if (excluded.length) criteria.$nor = excluded;
  // (included minus excluded) union tagged: explicit tags override exclusions.
  // A single Mongo query returns each entity once, even if several clauses match.
  return { $or: [criteria, tagged] };
}
