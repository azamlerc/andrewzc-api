import assert from "node:assert/strict";
import { test } from "node:test";
import { describeOpening } from "../agents/projectOpenings.js";
import { cityDate, planMetadataBackfill } from "../agents/projectMetadata.js";

const opening = {
  city: "Zagreb", country: "HR", type: "tram", date: "2026-12-10",
  lineName: "[8]", fromStation: " Zaprude ", toStation: "Hrelic",
};
const project = {
  _id: "existing", key: "zagreb-line-8-to-hrelic", prefix: "2026-12-10",
  country: "HR", type: "tram", end: "Hrelic",
};

test("Donostia and San Sebastián share the importer's city/date key", () => {
  const prefix = "2026-11-21";
  const edited = { key: "donostiasan-sebastian-topo-to-amara", name: "Lugariz to Amara",
    reference: "San Sebastián", prefix, country: "ES", type: "suburban" };
  const source = { city: "Donostia/San Sebastián", date: prefix, country: "ES", type: "metro",
    lineName: "T1", fromStation: "Lugaritz", toStation: "Amara" };
  const existingCityDates = new Set([cityDate(edited.reference, edited.prefix)]);
  assert.ok(existingCityDates.has(cityDate(source.city, source.date)));
  assert.ok(existingCityDates.has(cityDate("San Sebastian–Donostia", prefix)));
  assert.ok(!existingCityDates.has(cityDate("Bilbao", prefix)));
  assert.deepEqual(planMetadataBackfill([edited], [source]), [],
    "the alias prevents another insert without treating different modes as interchangeable");
});

test("the importer retains the line and endpoints using the existing project fields", () => {
  const { key, metadata } = describeOpening(opening);
  assert.equal(key, project.key);
  assert.deepEqual(metadata, { line: "Line 8", start: "Zaprude", end: "Hrelic" });
  assert.deepEqual(describeOpening({ ...opening, lineName: null, fromStation: "" }).metadata, { end: "Hrelic" });
});

test("backfill fills missing fields without creating records or overwriting concurrent edits", () => {
  const [operation, ...others] = planMetadataBackfill([project], [opening, opening]);
  assert.deepEqual(others, []);
  assert.deepEqual(operation.updateOne, {
    filter: { ...project, list: "projects", line: null, start: null, name: null, city: null, reference: null },
    update: { $set: { line: "Line 8", start: "Zaprude" } },
    upsert: false,
  });
  assert.deepEqual(planMetadataBackfill([{ ...project, line: "Line 8", start: "Zaprude" }], [opening]), []);
  assert.deepEqual(planMetadataBackfill([], [opening]), []);
});

test("a unique city and date can fill a renamed project, but two unmatched openings cannot", () => {
  const renamed = { ...project, key: "my-custom-key", name: "My project title", reference: "Zagreb" };
  assert.deepEqual(planMetadataBackfill([renamed], [opening])[0].updateOne.update.$set,
    { line: "Line 8", start: "Zaprude" });
  assert.deepEqual(planMetadataBackfill([renamed], [opening, { ...opening, lineName: "7", toStation: "Other" }]), []);
  assert.deepEqual(planMetadataBackfill([renamed, { ...renamed, _id: "other", key: "other" }], [opening]), []);
});

test("a combined Helsinki listing fills each manually split project without mixing endpoints", () => {
  const prefix = "2026-11-07";
  const projects = [
    { key: "kept-hki-11", name: "Line 11 to Kruunuvuorenranta", reference: "Helsinki", prefix },
    { key: "kept-hki-12", name: "Line 12 to Yliskylä", reference: "Helsinki", prefix },
  ];
  const updates = planMetadataBackfill(projects, [{
    city: "Helsinki", date: prefix, type: "tram", country: "FI",
    lineName: "Lines 11 & 12", fromStation: "Hakaniemi", toStation: "Kruunuvuorenranta/Yliskylä",
  }]);
  assert.deepEqual(updates.map(({ updateOne }) => updateOne.update.$set), [
    { line: "Line 11", start: "Hakaniemi", end: "Kruunuvuorenranta" },
    { line: "Line 12", start: "Hakaniemi", end: "Yliskylä" },
  ]);
});

test("separately listed Xiamen openings use the line to resolve the shared day", () => {
  const prefix = "2026-09-16";
  const projects = [4, 6].map(line => ({
    key: `custom-xiamen-${line}`, name: `Line ${line}`, reference: "Xiamen", prefix,
  }));
  const updates = planMetadataBackfill(projects, [6, 4].map(line => ({
    city: "Xiamen", date: prefix, type: "metro", country: "CN", isNewLine: true,
    lineName: `Line ${line}`, fromStation: `Start ${line}`, toStation: `End ${line}`,
  })));
  assert.deepEqual(updates.map(({ updateOne }) => updateOne.update.$set.end), ["End 4", "End 6"]);
});

test("backfill skips mismatched dates, conflicting metadata, and closures", () => {
  assert.deepEqual(planMetadataBackfill([project], [{ ...opening, date: "2026-12-09" }]), []);
  assert.deepEqual(planMetadataBackfill([project], [{ ...opening, isClosure: true }]), []);
  assert.deepEqual(planMetadataBackfill([{ ...project, end: "Other terminus" }], [opening]), []);
  assert.deepEqual(planMetadataBackfill([project], [opening, { ...opening, fromStation: "Other origin" }]), []);
});
