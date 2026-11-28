import { PASSES, type PassName } from "@second-self/shared";
import { parseArgs } from "node:util";
import { config } from "../config";
import { closeDb, db } from "../db";
import { fetchRulebook } from "../domain/rulebooks";
import { enqueueProcessing, setQueue } from "../pipeline";
import { PgBossQueue } from "../pipeline/queue";

// Re-run passes over a range of entries, optionally under another rulebook
// version, so the old runs and the new can be compared.
//
//   npm run pipeline:rerun -- --passes segment,connect --from 2026-11-01 --to 2026-11-30 --segment-version 2
//
// To read entries captured before extraction existed:
//
//   npm run pipeline:rerun -- --passes extract,resolve,connect,propose --from 2026-11-01 --to 2026-11-30
//
// The jobs are queued; a running server or worker does the work.

const { values } = parseArgs({
  options: {
    passes: { type: "string", default: "segment,connect" },
    from: { type: "string" },
    to: { type: "string" },
    "normalize-version": { type: "string" },
    "segment-version": { type: "string" },
    "extract-version": { type: "string" },
    "resolve-version": { type: "string" },
    "connect-version": { type: "string" },
    "propose-version": { type: "string" },
  },
});

const passes = values.passes.split(",").map((pass) => pass.trim()).filter((pass): pass is PassName => PASSES.includes(pass as PassName));
const versions: Partial<Record<PassName, number>> = {};
for (const pass of PASSES) {
  const version = Number(values[`${pass}-version`]);
  if (Number.isInteger(version) && version > 0) {
    // Checked here, before anything is queued.
    if (!(await fetchRulebook(pass, version).catch(() => null))) {
      console.error(`There is no ${pass} rulebook version ${version}.`);
      await closeDb();
      process.exit(1);
    }
    versions[pass] = version;
  }
}

let scope = db().selectFrom("entries").select("id");
if (values.from) scope = scope.where("occurred_on", ">=", values.from);
if (values.to) scope = scope.where("occurred_on", "<=", values.to);
const entries = await scope.orderBy("id").execute();

const queue = new PgBossQueue(config().databaseUrl);
setQueue(queue);
for (const entry of entries) await enqueueProcessing(entry.id, { trigger: "rerun", force: passes, versions });
console.log(`Queued ${entries.length} entries for ${passes.join(", ")}`);

await queue.stop();
await closeDb();
