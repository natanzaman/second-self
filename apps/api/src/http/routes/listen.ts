import type { Listen } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { listen } from "../../domain/listen";
import { isDate } from "../../domain/time";
import { invalid } from "../../errors";

export function listenRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { from?: string; to?: string; cursor?: string } }>("/api/listen", async (request): Promise<Listen> => {
    const { from, to, cursor } = request.query;
    if (from !== undefined && !isDate(from)) throw invalid("The first day is not a date. Write it like 2026-11-30.");
    if (to !== undefined && !isDate(to)) throw invalid("The last day is not a date. Write it like 2026-11-30.");
    if (from && to && from > to) throw invalid("The first day comes after the last.");
    if (cursor !== undefined && typeof cursor !== "string") throw invalid("That cursor is not valid.");
    return listen({ from: from ?? null, to: to ?? null, cursor: cursor ?? null });
  });
}
