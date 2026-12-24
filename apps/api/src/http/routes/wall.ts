import type { Wall } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { wall } from "../../domain/wall";
import { invalid } from "../../errors";

export function wallRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { kind?: string; cursor?: string } }>("/api/wall", async (request): Promise<Wall> => {
    const { kind, cursor } = request.query;
    if (kind !== undefined && kind !== "image" && kind !== "video") throw invalid("Choose image or video.");
    if (cursor !== undefined && typeof cursor !== "string") throw invalid("That cursor is not valid.");
    return wall({ kind: kind ?? null, cursor: cursor ?? null });
  });
}
