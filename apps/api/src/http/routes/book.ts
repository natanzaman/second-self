import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { BOOK_POLICY, bookEntries, bookPage } from "../../domain/book";
import { isDate } from "../../domain/time";
import { invalid } from "../../errors";

/** The page as it is written. A failure part way ends it; what is said of it never holds journal text. */
async function* guarded(page: AsyncGenerator<string>): AsyncGenerator<string> {
  try {
    yield* page;
  } catch (error) {
    console.error(`the book failed: ${(error as Error).constructor.name}`);
    throw new Error("The book stopped before its end");
  }
}

export function bookRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { from?: string; to?: string } }>("/api/book", async (request, reply) => {
    const { from, to } = request.query;
    if (!isDate(from)) throw invalid("The first day is not a date. Write it like 2026-11-30.");
    if (!isDate(to)) throw invalid("The last day is not a date. Write it like 2026-11-30.");
    if (from > to) throw invalid("The first day comes after the last.");
    const range = { from, to };
    const entries = await bookEntries(range);

    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Content-Disposition", `inline; filename="journal-${from}-to-${to}.html"`)
      .header("Content-Security-Policy", BOOK_POLICY)
      .header("Referrer-Policy", "no-referrer")
      .header("Cache-Control", "private, no-store")
      .send(Readable.from(guarded(bookPage(range, entries)), { objectMode: false }));
  });
}
