import assert from "node:assert/strict";
import test, { mock } from "node:test";

test("entity creation and modification use server-managed dates", async t => {
  let document;
  const updates = [];
  const entities = {
    async findOne() { return document; },
    async insertOne(doc) { document = doc; },
    async findOneAndUpdate(_filter, update) {
      updates.push(update);
      const now = new Date("2026-12-16T18:00:00Z");
      for (const field of Object.keys(update.$currentDate)) document[field] = now;
      Object.assign(document, update.$set);
      if (update.$addToSet?.images) document.images = update.$addToSet.images.$each;
      return document;
    },
  };
  mock.module("mongodb", { namedExports: { MongoClient: class {
    async connect() {}
    db() {
      return { collection(name) {
        return name === "entities" ? entities : { async findOne() { return { tags: ["reference"] }; } };
      } };
    }
  } } });
  t.after(() => mock.restoreAll());
  const { createEntity, updateEntity, appendEntityImages, enrichEntity } = await import("../database.js");
  const supplied = { dateCreated: "client created", dateModified: "client modified", updatedAt: "client updated" };
  const { doc } = await createEntity("places", { name: "Place", city: "Brussels", link: "https://example.test/", ...supplied });
  assert.ok(doc.dateCreated instanceof Date);
  assert.equal(doc.dateCreated, doc.dateModified);
  assert.equal(doc.dateCreated, doc.updatedAt);
  const created = doc.dateCreated;

  await updateEntity("places", "place", { name: "Updated", "dateCreated.child": "invalid", ...supplied });
  assert.deepEqual(updates.at(-1).$set, { name: "Updated" });
  assert.equal(doc.dateCreated, created);
  assert.equal(doc.dateModified.toISOString(), "2026-12-16T18:00:00.000Z");
  for (const deferTripTagging of [false, true]) {
    await appendEntityImages("places", "place", ["place1.jpg"], { deferTripTagging });
  }
  assert.deepEqual((await enrichEntity("places", "place")).enriched, ["reference"]);
  assert.deepEqual((await enrichEntity("places", "place")).enriched, []);
  assert.equal(updates.length, 4);
  for (const update of updates) assert.deepEqual(update.$currentDate, { dateModified: true, updatedAt: true });
  assert.equal(doc.dateCreated, created);
});
