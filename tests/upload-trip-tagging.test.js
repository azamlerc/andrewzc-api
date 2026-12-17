import test, { mock } from "node:test";
import assert from "node:assert/strict";

test("upload completion and deferred date saves tag exactly one trip and preserve prior tags", async t => {
  const firstTrip = { key: "mid-atlantic", startDate: "2022-12-21", endDate: "2022-12-30" };
  const secondTrip = { key: "next-trip", startDate: "2022-12-30", endDate: "2023-01-03" };
  let pages, entity, queries, updates, beforeUpdate;

  function reset(fields, candidates = [firstTrip]) {
    entity = { _id: "id", list: "places", key: "bridge", ...fields };
    pages = candidates;
    queries = [];
    updates = [];
    beforeUpdate = null;
  }

  const collections = {
    pages: { find(filter) {
      queries.push(filter);
      const { startDate: { $lte: date }, endDate: { $gte: end } } = filter;
      assert.equal(date, end);
      return { async toArray() { return pages.filter(p => p.startDate <= date && date <= p.endDate); } };
    } },
    entities: {
      async findOne() { return structuredClone(entity); },
      async findOneAndUpdate(filter, update) {
        updates.push({ filter, update });
        beforeUpdate?.();
        for (const [field, condition] of Object.entries(filter)) {
          if (field === "images.0") {
            if (Boolean(entity.images?.length) !== condition.$exists) return null;
          } else if (typeof condition !== "object") {
            assert.equal(entity[field], condition);
          } else if (Object.hasOwn(condition, "$eq")) {
            if (entity[field] !== condition.$eq) return null;
          } else if (condition.$exists === false) {
            if (Object.hasOwn(entity, field)) return null;
          } else if (condition.$type === "array" && !Array.isArray(entity[field])) return null;
        }
        Object.assign(entity, update.$set);
        for (const [field, value] of Object.entries(update.$addToSet ?? {})) {
          entity[field] = [...new Set([...(entity[field] ?? []), ...(value.$each ?? [value])])];
        }
        return structuredClone(entity);
      },
    },
  };

  mock.module("mongodb", { namedExports: { MongoClient: class {
    async connect() {}
    db() { return { collection: name => collections[name] }; }
  } } });
  t.after(() => mock.restoreAll());
  const { appendEntityImages, updateEntity } = await import("../database.js");

  await t.test("historical visit date matches either inclusive boundary and retries stay idempotent", async () => {
    for (const dateVisited of [firstTrip.startDate, firstTrip.endDate]) {
      reset({ dateVisited, trips: ["manual"] });
      for (let retry = 0; retry < 2; retry++) {
        const doc = await appendEntityImages("places", "bridge", ["bridge.jpg"]);
        assert.deepEqual(doc.trips, ["manual", "mid-atlantic"]);
        assert.deepEqual(doc.images, ["bridge.jpg"]);
        assert.deepEqual(updates.at(-1).update.$addToSet, {
          images: { $each: ["bridge.jpg"] }, trips: "mid-atlantic",
        });
      }
      assert.deepEqual(queries[0], { tags: "roadtrip", startDate: { $lte: dateVisited }, endDate: { $gte: dateVisited } });
    }
  });

  await t.test("overlap, no match and missing or invalid dates still allow uploads without a new tag", async () => {
    for (const dateVisited of ["2022-12-30", "2022-12-20", undefined, "2022-02-30", "2022-12"]) {
      reset({ ...(dateVisited === undefined ? {} : { dateVisited }), trips: ["manual"] }, [firstTrip, secondTrip]);
      const doc = await appendEntityImages("places", "bridge", ["bridge.jpg"]);
      assert.deepEqual(doc.trips, ["manual"]);
      assert.deepEqual(doc.images, ["bridge.jpg"]);
    }
  });

  await t.test("legacy trip strings survive the first automatic tag", async () => {
    for (const previous of [{ trips: "one two" }, { trip: "one two" }]) {
      reset({ dateVisited: "2022-12-21", ...previous });
      const doc = await appendEntityImages("places", "bridge", ["bridge.jpg"]);
      assert.deepEqual(doc.trips, ["one", "two", "mid-atlantic"]);
    }
  });

  await t.test("a date changed concurrently is matched again before adding tags", async () => {
    reset({ dateVisited: "2022-12-21", trips: [] }, [firstTrip, secondTrip]);
    beforeUpdate = () => { entity.dateVisited = "2023-01-01"; beforeUpdate = null; };
    const doc = await appendEntityImages("places", "bridge", ["bridge.jpg"]);
    assert.deepEqual(doc.trips, ["next-trip"]);
    assert.deepEqual(queries.map(q => q.startDate.$lte), ["2022-12-21", "2023-01-01"]);
  });

  await t.test("an unsaved upload date is matched only on opt-in save and only with images", async () => {
    reset({ dateVisited: "2022-12-21", trips: ["manual"] }, [firstTrip, secondTrip]);
    const attached = await appendEntityImages("places", "bridge", ["bridge.jpg"], { deferTripTagging: true });
    assert.deepEqual(attached.trips, ["manual"]);
    assert.equal(queries.length, 0);

    const patch = { dateVisited: "2023-01-01", trips: ["manual", "new-manual"] };
    const saved = await updateEntity("places", "bridge", patch, { tagTripFromVisitDate: true });
    assert.deepEqual(saved.trips, ["manual", "new-manual", "next-trip"]);
    assert.deepEqual(saved.images, ["bridge.jpg"]);
    assert.equal(saved.dateVisited, "2023-01-01");

    reset({});
    const noImage = await updateEntity("places", "bridge", { dateVisited: "2022-12-21" }, { tagTripFromVisitDate: true });
    assert.equal(noImage.trips, undefined);
    const ordinaryEdit = await updateEntity("places", "bridge", { dateVisited: "2023-01-01" });
    assert.equal(ordinaryEdit.trips, undefined);
  });

  await t.test("capture dates extend either end without losing a previously known visit", async () => {
    reset({ dateVisited: "2022-12-22" });
    const early = await appendEntityImages("places", "bridge", ["bridge1.jpg"], { photoDates: ["2022-12-21"] });
    assert.equal(early.dateVisited, "2022-12-21");
    assert.equal(early.dateLastVisited, "2022-12-22");
    const late = await appendEntityImages("places", "bridge", ["bridge2.jpg"], { photoDates: ["2022-12-28", "2022-12-27"] });
    assert.equal(late.dateVisited, "2022-12-21");
    assert.equal(late.dateLastVisited, "2022-12-28");
    const middle = await appendEntityImages("places", "bridge", ["bridge3.jpg"], { photoDates: ["2022-12-25", "2022-02-30"] });
    assert.equal(middle.dateVisited, late.dateVisited);
    assert.equal(middle.dateLastVisited, late.dateLastVisited);
  });

  await t.test("a single dated visit sets the first date and concurrent last dates are preserved", async () => {
    reset({});
    const options = { deferTripTagging: true, photoDates: ["2022-12-21"] };
    const first = await appendEntityImages("places", "bridge", ["bridge1.jpg"], options);
    assert.equal(first.dateVisited, "2022-12-21");
    assert.equal(first.dateLastVisited, undefined);
    beforeUpdate = () => { entity.dateLastVisited = "2022-12-30"; beforeUpdate = null; };
    const later = await appendEntityImages("places", "bridge", ["bridge2.jpg"], { ...options, photoDates: ["2022-12-27"] });
    assert.equal(later.dateLastVisited, "2022-12-30");
  });
});
