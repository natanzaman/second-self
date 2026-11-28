import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { apiRoot } from "../config";

// What each model costs, used only to record what each pipeline run cost.

let prices: Record<string, Record<string, number>> | null = null;

/** US dollars for some usage of a model, or null when its price is not on file. */
export function cost(model: string, quantities: Record<string, number>): number | null {
  prices ??= (parse(readFileSync(path.join(apiRoot(), "config/ai_prices.yml"), "utf8")) as Record<string, Record<string, number>> | null) ?? {};
  const table = prices[model];
  if (!table) return null;

  let total = 0;
  for (const [unit, amount] of Object.entries(quantities)) {
    const rate = table[unit];
    if (rate === undefined) return null;
    total += rate * amount;
  }
  return Math.round(total * 1e6) / 1e6;
}
