import { createLetterRequest, type LetterList, type LetterResponse } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { letterList, openLetter, sealLetter } from "../../domain/letters";
import { invalid } from "../../errors";
import { idParam, parseBody } from "../validate";

/** What is wrong with a new letter, said about the letter; never with any of its text. */
function newLetter(raw: unknown) {
  const { body, open_on } = (raw ?? {}) as { body?: unknown; open_on?: unknown };
  const { shape } = createLetterRequest;
  if (typeof body !== "string" || !body.trim()) throw invalid("The letter is empty.");
  if (!shape.body.safeParse(body).success) throw invalid("That is too long for one letter. It can hold 100,000 characters.");
  if (body.includes("\u0000")) throw invalid("The letter has a character in it that cannot be kept.");
  if (!shape.open_on.safeParse(open_on).success) throw invalid("Choose the day it can be opened, like 2027-11-30.");
  return parseBody(createLetterRequest, raw);
}

export function letterRoutes(app: FastifyInstance): void {
  app.get("/api/letters", async (): Promise<LetterList> => letterList());

  app.post("/api/letters", async (request, reply): Promise<LetterResponse> => {
    const { letter, created } = await sealLetter(newLetter(request.body));
    reply.code(created ? 201 : 200);
    return { letter };
  });

  app.post<{ Params: { id: string } }>("/api/letters/:id/open", async (request): Promise<LetterResponse> => ({ letter: await openLetter(idParam(request.params.id)) }));
}
