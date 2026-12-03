import { sql } from "kysely";
import { currentMeter, meterSpent } from "../ai/metering";
import { db } from "../db";
import { ownerTimeZone } from "../domain/extraction";

// A monthly ceiling on what the passes spend on models (AI_MONTHLY_LIMIT_USD,
// default $25; "none" or 0 switches it off).
//
// This month's spend is the sum of pipeline_runs.cost_usd since the first of
// the month where the owner lives. A run whose price is unknown (cost_usd null)
// cannot be counted. Before a pass makes a paid model call it checks the
// ceiling; once the spend has reached it, the pass does not call the model.
// Nothing captured is undone, and the entry says it is paused until a retry.

export const DEFAULT_MONTHLY_LIMIT_USD = 25;

/** The pass was stopped before a paid model call because this month's budget is used up. */
export class BudgetReached extends Error {}

/** The ceiling in dollars, or null when there is none. Throws on a value that is not a number. */
export function monthlyLimitUsd(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.AI_MONTHLY_LIMIT_USD?.trim();
  if (!raw) return DEFAULT_MONTHLY_LIMIT_USD;
  if (raw.toLowerCase() === "none") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error("AI_MONTHLY_LIMIT_USD must be a number of dollars, 0, or none.");
  return value === 0 ? null : value;
}

/** What the passes have spent since this month began in the owner's time zone, where the price was known. */
export async function monthSpendUsd(): Promise<number> {
  const zone = await ownerTimeZone();
  const { rows } = await sql<{ total: string | null }>`
    SELECT sum(cost_usd) AS total FROM pipeline_runs
    WHERE created_at >= (date_trunc('month', now() AT TIME ZONE ${zone}) AT TIME ZONE ${zone})
  `.execute(db());
  return Math.round(Number(rows[0]!.total ?? 0) * 1e6) / 1e6;
}

const dollars = (value: number) => `$${Number.isInteger(value) ? value : value.toFixed(2)}`;

/** The sentence an entry shows while it waits on the budget. */
export function pausedSentence(limit: number): string {
  return `Paused: this month's model budget of ${dollars(limit)} is used up. Raise AI_MONTHLY_LIMIT_USD or wait until next month.`;
}

/**
 * The reason a paid call may not be made now, or null when it may. Inside a
 * pipeline run, what the run has spent so far counts too: it is not in
 * pipeline_runs until the run ends.
 */
export async function budgetStop(): Promise<string | null> {
  const limit = monthlyLimitUsd();
  if (limit === null) return null;
  return (await monthSpendUsd()) + meterSpent(currentMeter()) >= limit ? pausedSentence(limit) : null;
}

/** Call before each paid model call: throws BudgetReached once this month's budget is used up. */
export async function checkBudget(): Promise<void> {
  const reason = await budgetStop();
  if (reason) throw new BudgetReached(reason);
}
