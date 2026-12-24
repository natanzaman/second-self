import type { BookRange, InputKind } from "@second-self/shared";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "kysely";
import { db, type Db } from "../db";
import { invalid } from "../errors";
import { withModelImage } from "../media";
import { storage } from "../storage";

// The book: a stretch of the journal as one web page laid out for printing.
// It holds everything it shows (the photographed pages are inside it as data)
// and can load or run nothing, so it reads the same saved to a phone.

export const BOOK_MAX_ENTRIES = 2000;
/** The longest side of a photographed page: sharp across an A5 page, a fraction of the original. */
const PICTURE_SIDE = 1400;
/** How long one picture may take to convert before the book goes on without it. */
export const PICTURE_LIMITS = { timeout_ms: 30_000 };

export interface BookEntry {
  id: number;
  occurred_on: string;
}

/** The entries a book of these days holds, in order. Refused, before anything is sent, when there are too many. */
export async function bookEntries(range: BookRange, conn: Db = db()): Promise<BookEntry[]> {
  const entries = await conn
    .selectFrom("entries")
    .select(["id", "occurred_on"])
    .where("archived_at", "is", null)
    .where("occurred_on", ">=", range.from)
    .where("occurred_on", "<=", range.to)
    .orderBy("occurred_on")
    .orderBy("id")
    .limit(BOOK_MAX_ENTRIES + 1)
    .execute();
  if (entries.length > BOOK_MAX_ENTRIES) throw invalid(`A book holds up to ${BOOK_MAX_ENTRIES.toLocaleString("en-GB")} entries. Choose a shorter stretch of days.`);
  return entries;
}

// --- words ----------------------------------------------------------------------

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (character) => ENTITIES[character]!);

/** Each paragraph is laid out in the direction of its own first letters; line breaks inside one stay. */
function paragraphs(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[^\S\n]*\n/)
    .map((part) => part.replace(/^\n+/, "").trimEnd())
    .filter((part) => part !== "")
    .map((part) => `<p dir="auto">${escape(part)}</p>`)
    .join("\n");
}

function inWords(day: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`)).replace(",", "");
}
const dayAndYear = (day: string) => inWords(day, { day: "numeric", month: "long", year: "numeric" });

/** "2026" for a whole year, else its first and last days. */
function rangeTitle({ from, to }: BookRange): string {
  const year = from.slice(0, 4);
  if (from === to) return dayAndYear(from);
  if (from === `${year}-01-01` && to === `${year}-12-31`) return year;
  const start = year === to.slice(0, 4) ? inWords(from, { day: "numeric", month: "long" }) : dayAndYear(from);
  return `${start} to ${dayAndYear(to)}`;
}

// --- the page -------------------------------------------------------------------

const STYLE = `
@page { size: A5; margin: 18mm 16mm 20mm; @bottom-center { content: counter(page); font: 9pt Georgia, serif; color: #666; } }
@page :first { @bottom-center { content: none; } }
* { box-sizing: border-box; }
html { color: #1c1a17; background: #fff; font: 17px/1.6 "Iowan Old Style", Palatino, "Palatino Linotype", Georgia, "Noto Serif", "Noto Serif Hebrew", "Times New Roman", serif; }
body { max-width: 34em; margin: 0 auto; padding: 0 24px 80px; }
h1, h2, h3 { font-weight: 600; line-height: 1.25; margin: 0; }
.cover { min-height: 90vh; display: flex; flex-direction: column; justify-content: center; text-align: center; }
.cover h1 { font-size: 2.4em; margin: 0.4em 0; text-wrap: balance; }
.cover p, .none, .stopped { color: #666; }
.month h2 { font-size: 1.7em; margin: 2em 0 1.4em; }
.entry { margin: 0 0 2.4em; }
.entry h3 { font-size: 0.9em; color: #666; margin-bottom: 0.5em; }
.entry p { margin: 0 0 0.8em; text-align: start; white-space: pre-wrap; overflow-wrap: anywhere; }
figure { margin: 0 0 1em; }
img { display: block; max-width: 100%; max-height: 90vh; margin: 0 auto; }
@media print {
  html { font-size: 10.5pt; line-height: 1.5; }
  body { max-width: none; margin: 0; padding: 0; }
  .cover { min-height: 0; height: 165mm; }
  .month { break-before: page; }
  .month h2 { margin-top: 0; }
  h2, h3 { break-after: avoid; }
  p { orphans: 2; widows: 2; }
  figure { break-inside: avoid; }
  figure + p { break-before: avoid; }
  /* Leaves room on the page for the words that go with it. */
  img { max-height: 105mm; }
}
`;

/** Nothing may be loaded and nothing run: only the styles above and pictures held in the page itself. */
const POLICY = `default-src 'none'; img-src data:; style-src 'sha256-${createHash("sha256").update(STYLE).digest("base64")}'; base-uri 'none'; form-action 'none'`;
export const BOOK_POLICY = `${POLICY}; frame-ancestors 'none'`;

let converting: Promise<unknown> = Promise.resolve();
/** One picture at a time across every book being made, so books cannot crowd out the rest of the server. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = converting.then(work);
  converting = turn.catch(() => {});
  return turn;
}

/** A photographed page as a data URL, or null when it is missing or cannot be read. */
async function pictureData(key: string): Promise<string | null> {
  try {
    const jpeg = await storage().withLocalFile(key, (file) => inTurn(() => withModelImage(file, (path) => readFile(path), undefined, PICTURE_SIDE, PICTURE_LIMITS.timeout_ms)));
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch (error) {
    console.error(`a page of the book could not be read: ${(error as Error).constructor.name}`);
    return null;
  }
}

interface BookInput {
  kind: InputKind;
  /** As it reads now; what was typed, when that has not been read yet. */
  text: string | null;
  /** The picture, as the JPEG made for showing when it has one. */
  key: string | null;
}

/** What one entry holds, a piece at a time, so no more than one picture is held at once. */
async function* entryPieces(entry: BookEntry, conn: Db): AsyncGenerator<string> {
  yield `<h3><time datetime="${entry.occurred_on}">${inWords(entry.occurred_on, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</time></h3>\n`;
  const inputs = await sql<BookInput>`
    SELECT assets.kind, coalesce(transcripts.text, assets.body) AS text, (
      SELECT files.key FROM files
      WHERE files.asset_id = assets.id AND assets.kind = 'image' AND files.role IN ('original', 'display')
      ORDER BY files.role = 'display' DESC, files.id LIMIT 1) AS key
    FROM assets
    LEFT JOIN transcripts ON transcripts.asset_id = assets.id AND transcripts.current
    WHERE assets.entry_id = ${entry.id}
    ORDER BY assets.position, assets.id`.execute(conn);

  let empty = true;
  for (const input of inputs.rows) {
    if (input.key) {
      empty = false;
      const picture = await pictureData(input.key);
      yield picture ? `<figure><img alt="The photographed page" src="${picture}"></figure>\n` : `<p class="none">A photographed page could not be shown here.</p>\n`;
    }
    const words = paragraphs(input.text ?? "");
    if (words) {
      empty = false;
      yield `${words}\n`;
    }
  }
  if (empty) yield `<p class="none">No words yet.</p>\n`;
}

/** The whole page, written one entry at a time. A failure part way is said on the page, which still ends as a page. */
export async function* bookPage(range: BookRange, entries: BookEntry[], conn: Db = db()): AsyncGenerator<string> {
  const title = rangeTitle(range);
  const count = entries.length === 0 ? "Nothing was written in these days." : entries.length === 1 ? "1 entry" : `${entries.length.toLocaleString("en-GB")} entries`;
  // The policy is in the page as well as its headers, for a copy saved to a phone.
  yield `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Journal, ${title}</title>
<style>${STYLE}</style>
</head>
<body>
<header class="cover">
<p>Second Self</p>
<h1>${title.replace(/(\d) (?=\p{Lu})/gu, "$1\u00a0")}</h1>
<p>${count}</p>
</header>
`;
  let month = "";
  let inEntry = false;
  let stopped = false;
  try {
    for (const entry of entries) {
      if (entry.occurred_on.slice(0, 7) !== month) {
        if (month) yield "</section>\n";
        month = entry.occurred_on.slice(0, 7);
        yield `<section class="month">\n<h2>${inWords(entry.occurred_on, { month: "long", year: "numeric" })}</h2>\n`;
      }
      inEntry = true;
      yield '<article class="entry">\n';
      yield* entryPieces(entry, conn);
      inEntry = false;
      yield "</article>\n";
    }
  } catch (error) {
    // Only the kind of failure is logged: its message could hold journal text.
    console.error(`the book failed: ${(error as Error).constructor.name}`);
    stopped = true;
  }
  if (inEntry) yield "</article>\n";
  if (month) yield "</section>\n";
  if (stopped) yield '<p class="stopped">This book stopped before its end. Try again.</p>\n';
  yield "</body>\n</html>\n";
}
