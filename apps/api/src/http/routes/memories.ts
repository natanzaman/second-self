import {
  addEvidenceRequest,
  createMemoryRequest,
  MEMORY_KINDS,
  updateEvidenceRequest,
  updateMemoryRequest,
  type CoreMemoryDetail,
  type CoreMemoryList,
} from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import type { ZodType } from "zod";
import { addEvidence, createMemory, listMemories, memoryDetail, removeEvidence, updateEvidence, updateMemory } from "../../domain/memories";
import { invalid } from "../../errors";
import { idParam } from "../validate";

// Core memories made by hand ("remember this"), each standing on its passages.
// Behind the session like every route; nothing here writes journal text to the log.

type WithId = { Params: { id: string } };
type WithEvidence = { Params: { id: string; evidence_id: string } };

const KIND = "Choose one of the kinds.";

/** What is wrong with a request, in a sentence the owner can read. */
const SENTENCES: Record<string, string> = {
  moment_id: "Say which passage this stands on.",
  statement: "Write the statement: one sentence, in your words.",
  kind: KIND,
  quote: "The quote is the passage's own words, as plain text.",
  note: "A note is one short line of text.",
  stance: "A passage either supports it or says the opposite.",
  level: "Choose Defining, Active or Background.",
  archived: "Archived is yes or no.",
};

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const field = parsed.error.issues[0]?.path.find((segment): segment is string => typeof segment === "string" && segment in SENTENCES);
  throw invalid(field ? SENTENCES[field]! : "That request could not be understood.");
}

export function memoryRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { kind?: string; archived?: string } }>("/api/memories", async (request): Promise<CoreMemoryList> => {
    const { kind, archived } = request.query;
    if (kind && !(MEMORY_KINDS as readonly string[]).includes(kind)) throw invalid(KIND);
    return listMemories({ kind: kind || null, archived: !!archived && archived !== "0" && archived !== "false" });
  });

  app.get<WithId>("/api/memories/:id", async (request): Promise<CoreMemoryDetail> => memoryDetail(idParam(request.params.id)));

  app.post("/api/memories", async (request, reply): Promise<CoreMemoryDetail> => {
    // The same memory sent again (a double tap) answers with the one already made.
    const { detail, created } = await createMemory(parse(createMemoryRequest, request.body));
    reply.code(created ? 201 : 200);
    return detail;
  });

  app.post<WithId>("/api/memories/:id/evidence", async (request, reply): Promise<CoreMemoryDetail> => {
    const { detail, added } = await addEvidence(idParam(request.params.id), parse(addEvidenceRequest, request.body));
    reply.code(added ? 201 : 200);
    return detail;
  });

  app.patch<WithId>("/api/memories/:id", async (request): Promise<CoreMemoryDetail> => updateMemory(idParam(request.params.id), parse(updateMemoryRequest, request.body)));

  app.patch<WithEvidence>("/api/memories/:id/evidence/:evidence_id", async (request): Promise<CoreMemoryDetail> => {
    const body = parse(updateEvidenceRequest, request.body);
    return updateEvidence(idParam(request.params.id), idParam(request.params.evidence_id), body.note);
  });

  app.delete<WithEvidence>("/api/memories/:id/evidence/:evidence_id", async (request): Promise<CoreMemoryDetail> =>
    removeEvidence(idParam(request.params.id), idParam(request.params.evidence_id)),
  );
}
