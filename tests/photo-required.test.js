import assert from "node:assert/strict";
import test, { mock } from "node:test";

test("photo-required entries publish only after upload and retain a photo", async t => {
  const key = "a-moment-123456abcdef";
  const filename = `${key}1.jpg`;
  const saved = new Map();
  let photoAvailable = false;

  mock.module("../aws.js", { namedExports: {
    isValidEntityImageFilename: (entityKey, name) => entityKey === key && name === filename,
    async hasImageUploadPair(list, name) {
      assert.equal(list, "moments");
      assert.equal(name, filename);
      return photoAvailable;
    },
  } });
  mock.module("mongodb", { namedExports: { MongoClient: class {
    async connect() {}
    db() {
      return { collection(name) {
        if (name === "pages") return { async findOne({ key }) { return { key, tags: key === "moments" ? ["photo-required"] : [] }; } };
        return {
          async findOne({ list, key }) { return saved.get(`${list}/${key}`) ?? null; },
          async insertOne(doc) { saved.set(`${doc.list}/${doc.key}`, doc); },
          async findOneAndUpdate({ list, key }, { $set }) {
            const doc = saved.get(`${list}/${key}`);
            return doc ? Object.assign(doc, $set) : null;
          },
        };
      } };
    }
  } } });
  t.after(() => mock.restoreAll());

  const { createEntity, updateEntity } = await import("../database.js");
  const payload = { name: "A moment", images: [filename] };
  await assert.rejects(createEntity("moments", { name: payload.name }), { status: 400 });
  await assert.rejects(createEntity("moments", payload, { uploadKey: key }), { status: 400 });
  assert.equal(saved.size, 0);

  photoAvailable = true;
  const { doc } = await createEntity("moments", payload, { uploadKey: key });
  assert.equal(doc.key, key);
  assert.deepEqual(doc.images, [filename]);
  assert.equal((await createEntity("moments", payload, { uploadKey: key })).doc, doc);
  assert.equal(saved.size, 1);

  await assert.rejects(updateEntity("moments", key, { images: [] }), { status: 400 });
  assert.deepEqual(saved.get(`moments/${key}`).images, [filename]);
  assert.equal((await updateEntity("moments", key, { name: "A new title" })).name, "A new title");
  assert.equal((await createEntity("places", { name: "A place" })).doc.key, "a-place");
});
