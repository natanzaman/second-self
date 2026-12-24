import { AsyncLocalStorage } from "node:async_hooks";
import { AiError } from "./types";

// What a pipeline run spends, counted call by call as each paid model call
// returns, so a run that fails part-way still records what it already paid
// for, and the monthly budget can be checked between one pass's calls.
//
// A pass runs inside a meter (see recordRun in src/pipeline/pass.ts). Every
// adapter `ai.for` hands out is metered: before a paid call it asks the
// meter's gate (the budget), and after it adds the call's cost. Outside a
// pass (search, the speech comparison) nothing is gated or counted.

export interface Meter {
  /** Each paid call's cost so far, null where the price is unknown. */
  costs: (number | null)[];
  /** Asked before each paid call; throws to stop it. */
  gate?: () => Promise<void>;
}

const meters = new AsyncLocalStorage<Meter>();

export function withMeter<T>(meter: Meter, work: () => Promise<T>): Promise<T> {
  return meters.run(meter, work);
}

export function currentMeter(): Meter | undefined {
  return meters.getStore();
}

/** What the meter has counted, where the price was known. */
export function meterSpent(meter: Meter | undefined): number {
  return (meter?.costs ?? []).reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
}

/** The adapters' methods that call a paid model, each answering with `cost_usd`. */
const PAID = new Set(["json", "transcribe", "readHandwriting", "embed"]);

/** The same adapter, its paid calls gated and counted by the meter in force. */
export function metered<T extends object>(adapter: T): T {
  return new Proxy(adapter, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof property !== "string" || !PAID.has(property) || typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const meter = meters.getStore();
        if (meter?.gate) await meter.gate();
        let result;
        try {
          result = await value.apply(target, args);
        } catch (error) {
          // The model answered and was paid, though the answer was of no use.
          if (meter && error instanceof AiError && error.accounting) meter.costs.push(error.accounting.cost_usd);
          throw error;
        }
        if (meter) meter.costs.push(typeof result?.cost_usd === "number" ? result.cost_usd : null);
        return result;
      };
    },
  });
}
