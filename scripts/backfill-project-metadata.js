// Preview: node --env-file=.env scripts/backfill-project-metadata.js
// Apply:   node --env-file=.env scripts/backfill-project-metadata.js --apply
import { pathToFileURL } from "node:url";
import { connectToMongo } from "../database.js";
import { planCachedMetadataBackfill } from "../agents/projectMetadata.js";

async function main(args) {
  if (args.some((arg) => arg !== "--apply")) {
    throw new Error("Usage: node --env-file=.env scripts/backfill-project-metadata.js [--apply]");
  }
  const apply = args.includes("--apply");
  const db = await connectToMongo();
  const entities = db.collection("entities");
  const updates = await planCachedMetadataBackfill(db);
  const result = apply && updates.length ? await entities.bulkWrite(updates, { ordered: false }) : null;
  const summary = JSON.stringify({
    apply,
    candidates: updates.map(({ updateOne }) => ({ key: updateOne.filter.key, ...updateOne.update.$set })),
    planned: updates.length,
    modified: result?.modifiedCount ?? 0,
    skippedAfterRecordChanged: result ? updates.length - result.matchedCount : 0,
  }, null, 2);
  await new Promise(resolve => process.stdout.write(`${summary}\n`, resolve));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(() => process.exit(0)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
