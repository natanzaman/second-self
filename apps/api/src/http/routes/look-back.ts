import type { EchoList, LookBackYear, OnThisDay, RandomDay } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { findEntry } from "../../domain/entries";
import { echoesOf, lookBackYear, onThisDay, randomDay } from "../../domain/look-back";
import { isDate } from "../../domain/time";
import { invalid } from "../../errors";
import { idParam } from "../validate";

/** 1900 to 9999, in digits alone; null when none was asked for. */
function yearParam(value: unknown): number | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^\d{4}$/.test(value) || Number(value) < 1900) throw invalid("That is not a year. Write it like 2026.");
  return Number(value);
}

export function lookBackRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { year?: string } }>("/api/look-back/year", async (request): Promise<LookBackYear> => lookBackYear(yearParam(request.query.year)));

  app.get("/api/look-back/today", async (): Promise<OnThisDay> => onThisDay());

  app.get<{ Querystring: { not?: string } }>("/api/look-back/random", async (request): Promise<RandomDay> => {
    const { not } = request.query;
    if (not !== undefined && !isDate(not)) throw invalid("That is not a date. Write it like 2026-11-30.");
    return randomDay(not ?? null);
  });

  app.get<{ Params: { id: string } }>("/api/entries/:id/echoes", async (request): Promise<EchoList> => {
    const entry = await findEntry(idParam(request.params.id));
    return { echoes: await echoesOf(entry.id) };
  });
}
