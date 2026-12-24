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

/** Asked before each paid call an entry's pass makes, beside the month's budget. Throws BudgetReached to stop it. */
export type PaidCallGate = (entryId: number, run: Pick<PipelineRunRow, "id" | "trigger">) => Promise<void>;

let extraGate: PaidCallGate | null = null;

/**
 * Sets the one extra gate (an import's own dollar limit), or removes it. It
 * runs inside the pass's meter, so `currentMeter()` holds what the run has
 * spent so far, which is not in pipeline_runs until the run ends.
 */
export function setPaidCallGate(gate: PaidCallGate | null): void {
  extraGate = gate;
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
  const meter: Meter = {
    costs: [],
    gate: async () => {
      await checkBudget();
      await extraGate?.(run.entryId, row);
    },
  };
  try {
    const outcome = await withMeter(meter, () => work(row, rulebook));
    return await finish({
      status: outcome.status ?? "succeeded",
      output: json(outcome.output),
      provider: outcome.provider ?? null,
      model: outcome.model ?? null,
      usage: json({ ...outcome.usage, ...unpriced(meter) }),
      // Every paid call the run made, whether or not the pass reported it.
      cost_usd: meter.costs.length > 0 ? spentOn(meter) : (outcome.cost_usd ?? null),
    });
  } catch (error) {
    // A run that fails still records what it paid for, so the budget sees it.
    const unknown = unpriced(meter);
    await finish({ status: "failed", cost_usd: spentOn(meter), ...(unknown ? { usage: json(unknown) } : {}), error: `${(error as Error).constructor.name}: ${(error as Error).message}` });
    throw error;
  }
}

/** What the run's calls cost where the price is known, or null when none is. */
function spentOn(meter: Meter): number | null {
  return meter.costs.some((cost) => cost !== null) ? Math.round(meterSpent(meter) * 1e6) / 1e6 : null;
}

/** Says in the run's usage how many calls its cost leaves out, their price being unknown. */
function unpriced(meter: Meter): { unpriced_calls: number } | null {
  const calls = meter.costs.filter((cost) => cost === null).length;
  return calls > 0 && calls < meter.costs.length ? { unpriced_calls: calls } : null;
}

/** Adds up per-call costs, or null if any call's price is unknown. */
export function totalCost(costs: (number | null)[]): number | null {
  if (costs.length === 0 || costs.some((cost) => cost === null)) return null;
  return Math.round(costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) * 1e6) / 1e6;
}
