import { createChapterRequest, updateChapterRequest, type ChapterDetail, type ChapterList, type ChapterResponse, type EntryList } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import type { ZodType } from "zod";
import { chapterDetail, chapterEntries, createChapter, listChapters, setChapterArchived, updateChapter } from "../../domain/chapters";
import { entrySummaries } from "../../domain/present";
import { invalid } from "../../errors";
import { idParam } from "../validate";

type WithId = { Params: { id: string } };

/** What is wrong with a request, in a sentence the owner can read. */
const SENTENCES: Record<string, string> = {
  title: "Give the chapter a title of up to 200 letters.",
  note: "Keep the note under 10,000 letters.",
  starts_on: "Say which day it starts, like 2026-11-30.",
  ends_on: "Say which day it ends, like 2026-11-30, or leave it open.",
};

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  throw invalid(SENTENCES[String(parsed.error.issues[0]?.path[0])] ?? "That request could not be understood.");
}

export function chapterRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { archived?: string } }>("/api/chapters", async (request): Promise<ChapterList> => {
    const { archived } = request.query;
    return listChapters(!!archived && archived !== "0" && archived !== "false");
  });

  app.post("/api/chapters", async (request, reply): Promise<ChapterResponse> => {
    const { chapter, created } = await createChapter(parse(createChapterRequest, request.body));
    reply.code(created ? 201 : 200);
    return { chapter };
  });

  app.get<WithId>("/api/chapters/:id", async (request): Promise<ChapterDetail> => chapterDetail(idParam(request.params.id)));

  app.patch<WithId>("/api/chapters/:id", async (request): Promise<ChapterResponse> => ({
    chapter: await updateChapter(idParam(request.params.id), parse(updateChapterRequest, request.body)),
  }));

  app.post<WithId>("/api/chapters/:id/archive", async (request): Promise<ChapterResponse> => ({ chapter: await setChapterArchived(idParam(request.params.id), true) }));
  app.post<WithId>("/api/chapters/:id/unarchive", async (request): Promise<ChapterResponse> => ({ chapter: await setChapterArchived(idParam(request.params.id), false) }));

  app.get<WithId & { Querystring: { cursor?: string } }>("/api/chapters/:id/entries", async (request): Promise<EntryList> => {
    const page = await chapterEntries(idParam(request.params.id), request.query.cursor ?? null);
    return { entries: await entrySummaries(page.entries), next_cursor: page.nextCursor };
  });
}
