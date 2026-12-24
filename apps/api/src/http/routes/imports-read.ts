import { readImportRequest, type ImportEstimate, type ImportResponse } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { db } from "../../db";
import { invalid, notFound } from "../../errors";
import { estimateImport } from "../../imports/estimate";
import { pauseReading, startReading } from "../../imports/reading";
import { findImport, presentImport } from "../../imports/store";
import { idParam } from "../validate";

// Reading an import with AI: what it would cost, starting it, and pausing it.

type WithId = { Params: { id: string } };

async function importId(value: string): Promise<number> {
  const id = idParam(value);
  if (!(await db().selectFrom("imports").select("id").where("id", "=", id).executeTakeFirst())) throw notFound();
  return id;
}

export function importReadRoutes(app: FastifyInstance): void {
  app.get<WithId>("/api/imports/:id/estimate", async (request): Promise<ImportEstimate> => estimateImport(await importId(request.params.id)));

  app.post<WithId>("/api/imports/:id/read", async (request, reply) => {
    const id = await importId(request.params.id);
    const body = readImportRequest.safeParse(request.body ?? {});
    if (!body.success) throw invalid(body.error.issues[0]?.path[0] === "limit_usd" ? "The limit is an amount in dollars, above 0 and at most 1000." : "Choose at least one year.");
    await startReading(id, body.data.years, body.data.limit_usd);
    return reply.code(202).send({ import: await presentImport(await findImport(id)) } satisfies ImportResponse);
  });

  app.post<WithId>("/api/imports/:id/read/pause", async (request): Promise<ImportResponse> => {
    const id = await importId(request.params.id);
    await pauseReading(id, "You paused it.");
    return { import: await presentImport(await findImport(id)) };
  });
}
