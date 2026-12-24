import { createDecisionRequest, reviewDecisionRequest, updateDecisionRequest, type DecisionList, type DecisionResponse } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import type { ZodType } from "zod";
import { createDecision, listDecisions, reviewDecision, setDecisionArchived, updateDecision } from "../../domain/decisions";
import { invalid } from "../../errors";
import { idParam, parseBody } from "../validate";

type WithId = { Params: { id: string } };

/** What is wrong with each field of a decision, said to the owner. */
const SENTENCES: Record<string, string> = {
  title: "Say what you decided, in at most 300 characters.",
  why: "Why is plain text, at most 20,000 characters.",
  expected: "What you expect is plain text, at most 20,000 characters.",
  confidence: "How sure you are is a whole number from 0 to 100.",
  decided_on: "The day you decided has to be a real day, like 2026-11-30.",
  review_on: "The day to look again has to be a real day, like 2026-11-30.",
  verdict: "Say whether it went better than expected, as expected or worse.",
  outcome: "How it turned out is plain text, at most 20,000 characters.",
};

function readBody<T>(schema: ZodType<T>, body: unknown): T {
  const field = schema.safeParse(body ?? {}).error?.issues[0]?.path[0];
  if (typeof field === "string" && SENTENCES[field]) throw invalid(SENTENCES[field]);
  return parseBody(schema, body);
}

export function decisionRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { archived?: string } }>("/api/decisions", async (request): Promise<DecisionList> => listDecisions(request.query.archived === "1"));

  app.post("/api/decisions", async (request, reply): Promise<DecisionResponse> => {
    const { decision, created } = await createDecision(readBody(createDecisionRequest, request.body));
    reply.code(created ? 201 : 200);
    return { decision };
  });

  app.patch<WithId>("/api/decisions/:id", async (request): Promise<DecisionResponse> => {
    const id = idParam(request.params.id);
    return { decision: await updateDecision(id, readBody(updateDecisionRequest, request.body)) };
  });

  app.post<WithId>("/api/decisions/:id/review", async (request): Promise<DecisionResponse> => {
    const id = idParam(request.params.id);
    const { verdict, outcome } = readBody(reviewDecisionRequest, request.body);
    return { decision: await reviewDecision(id, verdict, outcome) };
  });

  app.post<WithId>("/api/decisions/:id/archive", async (request): Promise<DecisionResponse> => ({ decision: await setDecisionArchived(idParam(request.params.id), true) }));
  app.post<WithId>("/api/decisions/:id/unarchive", async (request): Promise<DecisionResponse> => ({ decision: await setDecisionArchived(idParam(request.params.id), false) }));
}
