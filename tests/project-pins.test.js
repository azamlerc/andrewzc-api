import assert from "node:assert/strict";
import { test } from "node:test";
import { matchProjectPin, runProjectPins } from "../agents/projectPins.js";

const today = "2026-12-10";
const project = { key: "zagreb-line-8-to-hrelic", reference: "Zagreb", country: "HR",
  type: "tram", line: "Line 8", prefix: today, start: "Zaprude", end: "Hrelic" };
const stops = new Map([
  ["start", { stop_id: "start", stop_name: "Zapruđe", stop_lon: "16.001", stop_lat: "45.778" }],
  ["end", { stop_id: "end", stop_name: "Kamenarka", stop_lon: "16.007078", stop_lat: "45.764357" }],
]);
const trip = { route_id: "8", service_id: "day", trip_headsign: "Hrelić",
  calls: [{ id: "start" }, { id: "end" }] };
const feed = { routes: new Map([["8", { route_short_name: "8", route_type: "0" }]]),
  trips: [trip], stops, serviceByDay: new Map([[today, new Set(["day"])]]), feedVersion: "399" };

test("an opening-day terminus must be on the verified line and serve the start station", () => {
  const pin = matchProjectPin(project, feed, today);
  assert.equal(pin.match, "opening-day-headsign");
  assert.deepEqual(pin.location.coordinates, [16.007078, 45.764357]);
  assert.equal(matchProjectPin({ ...project, start: "Another station" }, feed, today), null);
  assert.equal(matchProjectPin({ ...project, line: "Line 9" }, feed, today), null);
});

test("historical matching uses named stops on the same trip and does not infer a current terminal from a headsign", () => {
  const historical = { ...project, prefix: "2025-01-03" };
  assert.equal(matchProjectPin(historical, feed, today), null);
  assert.equal(matchProjectPin({ ...historical, end: "Kamenarka" }, feed, today)?.match, "station-name");
  assert.equal(matchProjectPin({ ...historical, end: "Kamenarka", start: null }, feed, today), null);
});

test("a pins-only dry run never writes and the recurring stage selects only pending rows", async () => {
  const readFilters = [];
  const db = { collection() { return {
    find(filter) { readFilters.push({ ...filter }); return { toArray: async () => [] }; },
    bulkWrite() { assert.fail("no write expected"); },
  }; } };
  await runProjectPins({ dryRun: true, today, db });
  await runProjectPins({ dryRun: false, pendingOnly: true, today, db });
  assert.deepEqual(readFilters, [
    { list: "projects", location: null },
    { list: "projects", location: null, pinPending: true },
  ]);
});
