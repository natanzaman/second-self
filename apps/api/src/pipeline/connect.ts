import { sql } from "kysely";
import { ai } from "../ai";
import { db, vector } from "../db";
import type { MomentRow, PipelineRunRow, Rulebook } from "../db/schema";
import { param } from "../domain/rulebooks";
import { recordRun, totalCost, type Outcome, type PassContext } from "./pass";

// Pass 5, phase 1 scope: store an embedding for each moment so similar moments
// can be found. With no embedding model configured the pass is skipped and
// search falls back to matching words.

export async function connect(entryId: number, context: PassContext): Promise<PipelineRunRow | null> {
  const model = ai.configuration().embedding?.model ?? null;
  let scope = db().selectFrom("moments").selectAll().where("entry_id", "=", entryId).where("active", "=", true);
  if (model) scope = scope.where(sql<boolean>`(embedding IS NULL OR embedding_model IS DISTINCT FROM ${model})`);
  const pending = await scope.orderBy("id").execute();

  if (pending.length === 0 && model) return null;
  // With no embedding model, say so once per entry rather than on every run.
  if (!model && !ai.available("embedding")) {
    const said = await db().selectFrom("pipeline_runs").select("id").where("entry_id", "=", entryId).where("pass", "=", "connect").where("status", "=", "skipped").executeTakeFirst();
    if (said) return null;
  }

  return recordRun(context, { pass: "connect", entryId, input: { moment_ids: pending.map((moment) => moment.id) } }, async (_run, rulebook) => {
    if (!ai.available("embedding")) return { output: { reason: "No embedding model is configured" }, status: "skipped" };
    return embed(pending, rulebook);
  });
}

async function embed(moments: MomentRow[], rulebook: Rulebook): Promise<Outcome> {
  const embedder = ai.for("embedding");
  const batchSize = param(rulebook, "batch_size", 96);
  const usage: Record<string, number> = {};
  const costs: (number | null)[] = [];
  let dimensions: number | null = null;
  let model: string | null = null;

  for (let start = 0; start < moments.length; start += batchSize) {
    const batch = moments.slice(start, start + batchSize);
    const result = await embedder.embed(batch.map((moment) => moment.text), { purpose: "document" });
    model = result.model;
    for (const [index, moment] of batch.entries()) {
      const values = result.vectors[index]!;
      dimensions = values.length;
      await db().updateTable("moments").set({ embedding: vector(values), embedding_model: result.model, updated_at: new Date() }).where("id", "=", moment.id).execute();
    }
    for (const [key, value] of Object.entries(result.usage)) usage[key] = (usage[key] ?? 0) + Math.trunc(Number(value) || 0);
    costs.push(result.cost_usd);
  }

  return { output: { embedded: moments.length, dimensions }, provider: embedder.provider, model, usage, cost_usd: totalCost(costs) };
}
