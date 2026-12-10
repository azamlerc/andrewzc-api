// Defaults to a read-only preview. This command never runs the UrbanRail parser.
import { runProjectPins } from "../agents/projectPins.js";
import { planCachedMetadataBackfill } from "../agents/projectMetadata.js";
import { connectToMongo } from "../database.js";

try {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== "--apply")) {
    throw new Error("Usage: node --env-file=.env scripts/backfill-project-pins.js [--apply]");
  }
  const dryRun = !args.includes("--apply");
  const db = await connectToMongo();
  const metadataUpdates = dryRun ? await planCachedMetadataBackfill(db) : [];
  const result = await runProjectPins({ dryRun, db, metadataUpdates });
  if (dryRun) result.wouldFillMetadata = metadataUpdates.map(({ updateOne }) =>
    ({ key: updateOne.filter.key, ...updateOne.update.$set }));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`, () => process.exit(0));
} catch (error) {
  process.stderr.write(`${error.message}\n`, () => process.exit(1));
}
