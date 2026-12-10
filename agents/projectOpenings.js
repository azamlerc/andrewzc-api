import { toKebabCase } from "./hygieneHelpers.js";

// Human-readable type labels for name generation
const TYPE_LABELS = {
  metro: "Metro",
  monorail: "Monorail",
  tram: "Tram",
  "light-rail": "Light Rail",
  suburban: "Suburban",
  "people-mover": "People Mover",
};

// UrbanRail now writes route identifiers in square brackets, e.g. "[12]",
// "[9·12·16]", and "[U80/81]". Normalize them before a display name or key
// is generated, so a presentation change upstream cannot create duplicates.
function normalizeLineName(raw) {
  const lineName = raw?.trim();
  if (!lineName) return null;

  const match = lineName.match(/^\[([^\]]+)\]$/);
  if (!match) return lineName;

  const identifier = match[1].trim();
  if (/^\d+$/.test(identifier)) return `Line ${identifier}`;

  const lines = identifier.split(/[·,;/&]+/).map((part) => part.trim()).filter(Boolean);
  if (lines.length > 1 && lines.every((line) => /^\d+$/.test(line))) {
    return `Lines ${lines.slice(0, -1).join(", ")} & ${lines.at(-1)}`;
  }

  return identifier;
}

// Shared by the scheduled importer and the update-only historical backfill.
export function describeOpening(opening) {
  if (!opening.city || !opening.date) return null;

  const type = normalizeType(opening.type);
  const country = opening.country?.toUpperCase() ?? null;
  const lineName = normalizeLineName(opening.lineName);
  const start = typeof opening.fromStation === "string" ? opening.fromStation.trim() : null;
  const end = typeof opening.toStation === "string" ? opening.toStation.trim() : null;

  let name;
  if (opening.isNewSystem) {
    name = TYPE_LABELS[type] ?? "Metro";
  } else if (opening.isNewLine) {
    name = lineName ?? TYPE_LABELS[type] ?? "New Line";
  } else {
    const dest = opening.toStation ?? opening.fromStation ?? null;
    if (dest) {
      name = lineName ? `${lineName} to ${dest}` : `to ${dest}`;
    } else {
      name = lineName ?? TYPE_LABELS[type] ?? "Extension";
    }
  }

  const key = toKebabCase(`${opening.city} ${name}`);
  if (!key) return null;
  const metadata = {};
  if (lineName) metadata.line = lineName;
  if (start) metadata.start = start;
  if (end) metadata.end = end;
  return { key, name, type, country, metadata };
}

// ---- Normalize type to our controlled vocabulary ----

function normalizeType(raw) {
  if (!raw) return "metro";
  const s = raw.toLowerCase();
  if (s.includes("monorail")) return "monorail";
  if (s.includes("light-rail") || s.includes("light rail") || s.includes("lrt")) return "light-rail";
  if (s.includes("tram") || s.includes("streetcar")) return "tram";
  if (s.includes("suburban") || s.includes("commuter") || s.includes("s-bahn") || s.includes("rer")) return "suburban";
  if (s.includes("people") || s.includes("automated") || s.includes("apm")) return "people-mover";
  if (s.includes("cable")) return "people-mover";
  return "metro";
}
