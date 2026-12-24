import type { PassName, RunTrigger } from "@second-self/shared";
import { meterSpent, withMeter, type Meter } from "../ai/metering";
import { db, json } from "../db";
import type { PipelineRunRow, Rulebook } from "../db/schema";
import { fetchRulebook, rulebookLabel } from "../domain/rulebooks";
import { checkBudget } from "./budget";

// Shared bookkeeping: every pass records a pipeline run with what it was given,
// what it produced, which model answered, what it cost and which rules applied.

export interface PassContext {
  trigger: RunTrigger;
  /** Rulebook versions to use instead of the active ones, per pass. */
  versions: Partial<Record<PassName, number>>;
  /** The job's stop signal: aborted when the queue has given up on this attempt. */
  signal?: AbortSignal;
  /** Called when a pass left paid work undone because this month's model budget is used up. */
  onBudgetReached?: (reason: string) => void;
}

export interface Outcome {
  output: unknown;
  provider?: string | null;
  model?: string | null;
  usage?: Record<string, number>;
  cost_usd?: number | null;
  status?: "succeeded" | "skipped";
}

export async function recordRun(
  context: PassContext,
  run: { pass: PassName; entryId: number; assetId?: number | null; input: unknown },
  work: (run: PipelineRunRow, rulebook: Rulebook) => Promise<Outcome>,
): Promise<PipelineRunRow> {
  const rulebook = await fetchRulebook(run.pass, context.versions[run.pass]);
  const started = new Date();
  const row = await db()
    .insertInto("pipeline_runs")
    .values({
      entry_id: run.entryId,
      asset_id: run.assetId ?? null,
      rulebook_id: rulebook.id,
      pass: run.pass,
      rule_version: rulebookLabel(rulebook),
      trigger: context.trigger,
      status: "running",
      input: json(run.input),
      started_at: started,
    })
    .returningAll()
    .executeTakeFirstOrThrow();

  const finish = (values: { status: string; output?: string; provider?: string | null; model?: string | null; usage?: string; cost_usd?: number | null; error?: string }) => {
    const finished = new Date();
    return db()
      .updateTable("pipeline_runs")
      .set({ ...values, finished_at: finished, duration_ms: finished.getTime() - started.getTime(), updated_at: finished })
      .where("id", "=", row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
  };

  // Each paid call is checked against the budget first and counted as it returns.
  const meter: Meter = { costs: [], gate: checkBudget };
  // What the paid calls are known to have cost, or null when none has a known price.
  const spent = () => (meter.costs.some((cost) => cost !== null) ? Math.round(meterSpent(meter) * 1e6) / 1e6 : null);
  try {
    const outcome = await withMeter(meter, () => work(row, rulebook));
    return await finish({
      status: outcome.status ?? "succeeded",
      output: json(outcome.output),
      provider: outcome.provider ?? null,
      model: outcome.model ?? null,
      usage: json(outcome.usage ?? {}),
      // The meter saw every paid call, also those the outcome leaves out: answers
      // thrown away for the rules, and embeddings made beside a model's answer.
      cost_usd: spent() ?? outcome.cost_usd ?? null,
    });
  } catch (error) {
    // A run that fails still records what it paid for, so the budget sees it.
    await finish({ status: "failed", cost_usd: spent(), error: `${(error as Error).constructor.name}: ${(error as Error).message}` });
    throw error;
  }
}

/** Adds up per-call costs, or null if any call's price is unknown. */
export function totalCost(costs: (number | null)[]): number | null {
  if (costs.length === 0 || costs.some((cost) => cost === null)) return null;
  return Math.round(costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) * 1e6) / 1e6;
}
