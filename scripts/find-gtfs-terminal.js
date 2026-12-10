import { readFile } from "node:fs/promises";
import { findGtfsTerminal, readGtfs, stationName } from "../connectors/gtfs.js";

const [file, route, headsign, day] = process.argv.slice(2);
try {
  if (!file || !route || !headsign || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) {
    throw new Error("Usage: node scripts/find-gtfs-terminal.js FEED.zip ROUTE HEADSIGN YYYY-MM-DD");
  }
  const feed = await readGtfs(await readFile(file), [day],
    row => stationName(row.route_short_name) === stationName(route), { headsign });
  const terminal = findGtfsTerminal(feed, day, headsign);
  if (!terminal) throw new Error(`No unique terminal for route ${route} toward ${headsign} on ${day}`);
  console.log(JSON.stringify(terminal));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
