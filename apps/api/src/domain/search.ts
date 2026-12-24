import { SEARCH_LIMIT, type EntryKind, type SearchResponse, type SearchResult } from "@second-self/shared";
import { sql, type RawBuilder } from "kysely";
import { AiError, ai } from "../ai";
import { db, vector } from "../db";
import { HttpError, invalid } from "../errors";
import { entityRef, survivor } from "./entities";

// Search over moments. Matching words always works; when an embedding model is
// configured, moments that mean something similar are found too, and the two
// rankings are blended.
//
// Filters (days, kind of entry, who or what) narrow both. With filters and no
// words there is nothing to rank by: the newest matching moments come back.

const OPEN = "\u0001";
const CLOSE = "\u0002";
const RRF_K = 60;
const BETWEEN = " … ";
/** What was left out is put back when it is no longer than this. */
const SMALL_GAP = 60;

export interface SearchOptions {
  from?: string | null;
  to?: string | null;
  kind?: string | null;
  /** Only moments that mention this one. One that was merged away stands for its survivor. */
  entity?: number | null;
  limit?: number;
}

interface Row {
  id: number;
  asset_id: number;
  position: number;
  start_char: number;
  end_char: number;
  start_ms: number | null;
  end_ms: number | null;
  text: string;
  label: string | null;
  entry_id: number;
  entry_kind: string;
  occurred_on: string;
  occurred_at: Date | null;
  headline?: string;
  distance?: number;
}

const COLUMNS = sql`
  moments.id, moments.asset_id, moments.position, moments.start_char, moments.end_char, moments.start_ms, moments.end_ms,
  moments.text, moments.label, entries.id AS entry_id, entries.kind AS entry_kind, entries.occurred_on, entries.occurred_at`;

function scope(options: SearchOptions): RawBuilder<unknown> {
  const conditions = [sql`moments.active`, sql`entries.archived_at IS NULL`];
  if (options.from) conditions.push(sql`entries.occurred_on >= ${options.from}::date`);
  if (options.to) conditions.push(sql`entries.occurred_on <= ${options.to}::date`);
  if (options.kind) conditions.push(sql`entries.kind = ${options.kind}`);
  // Merging moves every mention to the survivor, so its id alone finds them all.
  if (options.entity) conditions.push(sql`EXISTS (SELECT 1 FROM mentions m WHERE m.moment_id = moments.id AND m.active AND m.entity_id = ${options.entity})`);
  return sql.join(conditions, sql` AND `);
}

async function byWords(query: string, options: SearchOptions, limit: number): Promise<Row[]> {
  const headline = `StartSel=${OPEN}, StopSel=${CLOSE}, MaxFragments=2, MinWords=8, MaxWords=32, FragmentDelimiter=…`;
  const result = await sql<Row>`
    SELECT ${COLUMNS}, ts_rank_cd(moments.tsv, q) AS rank, ts_headline('english', moments.text, q, ${headline}) AS headline
    FROM moments
    JOIN entries ON entries.id = moments.entry_id,
         websearch_to_tsquery('english', ${query}) q
    WHERE ${scope(options)} AND moments.tsv @@ q
    ORDER BY rank DESC, entries.occurred_on DESC
    LIMIT ${limit}`.execute(db());
  return result.rows;
}

async function byMeaning(query: string, options: SearchOptions, limit: number): Promise<Row[]> {
  const model = ai.configuration().embedding?.model;
  if (!model) return [];

  try {
    const any = await sql<{ id: number }>`
      SELECT moments.id FROM moments JOIN entries ON entries.id = moments.entry_id
      WHERE ${scope(options)} AND moments.embedding_model = ${model} LIMIT 1`.execute(db());
    if (any.rows.length === 0) return [];

    const embedder = ai.for("embedding");
    const embedded = await embedder.embed([query], { purpose: "query" });
    const literal = vector(embedded.vectors[0]!);
    const result = await sql<Row>`
      SELECT ${COLUMNS}, (moments.embedding <=> ${literal}::vector) AS distance
      FROM moments JOIN entries ON entries.id = moments.entry_id
      WHERE ${scope(options)} AND moments.embedding_model = ${model}
      ORDER BY distance
      LIMIT ${Math.floor(limit / 2)}`.execute(db());
    return result.rows.filter((row) => Number(row.distance) < embedder.maxDistance);
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    console.warn(`semantic search unavailable: ${error.constructor.name}`);
    return [];
  }
}

/** Without words: newest day first, and an entry's own moments in the order they were said. */
async function newest(options: SearchOptions, limit: number): Promise<Row[]> {
  const result = await sql<Row>`
    SELECT ${COLUMNS}
    FROM moments JOIN entries ON entries.id = moments.entry_id JOIN assets ON assets.id = moments.asset_id
    WHERE ${scope(options)}
    ORDER BY entries.occurred_on DESC, entries.id DESC, assets.position, assets.id, moments.position, moments.id
    LIMIT ${limit}`.execute(db());
  return result.rows;
}

/** Who or what to narrow to, as it stands now. */
async function narrowedTo(id: number) {
  try {
    return entityRef(await survivor(id));
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) throw invalid("That person or thing is not in your journal.");
    throw error;
  }
}

function present(row: Row, highlight: SearchResult["highlight"], matched: SearchResult["matched"]): SearchResult {
  return {
    id: row.id,
    position: row.position,
    start_char: row.start_char,
    end_char: row.end_char,
    start_ms: row.start_ms,
    end_ms: row.end_ms,
    text: row.text,
    label: row.label,
    highlight,
    matched,
    input_id: row.asset_id,
    entry: { id: row.entry_id, kind: row.entry_kind as EntryKind, occurred_on: row.occurred_on, occurred_at: row.occurred_at ? row.occurred_at.toISOString() : null },
  };
}

/**
 * Postgres cuts its passages at the words it counts, so even a one-line moment
 * can lose its first "A" and its full stop. This puts short pieces that were
 * left out back, and marks the longer ones with "…".
 */
export function wholePassage(text: string, headline: string): string {
  let passage = "";
  let at = 0;
  // Split at the bare mark: Postgres may drop the spaces round it. One of the text's own is put back like any small gap.
  for (const piece of headline.split(/\s*…\s*/)) {
    const plain = piece.split(OPEN).join("").split(CLOSE).join("");
    const start = text.indexOf(plain, at);
    if (start === -1) return headline;
    const skipped = text.slice(at, start);
    passage += (skipped.length <= SMALL_GAP ? skipped : at === 0 ? BETWEEN.trimStart() : BETWEEN) + piece;
    at = start + plain.length;
  }
  const rest = text.slice(at);
  return passage + (rest.length <= SMALL_GAP ? rest : BETWEEN.trimEnd());
}

/** [{ text, hit }] so the client never has to trust HTML from the server. */
function fragments(headline: string): { text: string; hit: boolean }[] {
  return headline
    .split(new RegExp(`(${OPEN}[\\s\\S]*?${CLOSE})`))
    .filter((piece) => piece.length > 0)
    .map((piece) => {
      const hit = piece.startsWith(OPEN);
      return { text: hit ? piece.split(OPEN).join("").split(CLOSE).join("") : piece, hit };
    });
}

export async function search(rawQuery: unknown, asked: SearchOptions = {}): Promise<SearchResponse> {
  const query = String(rawQuery ?? "").replace(/\s+/g, " ").trim();
  const entity = asked.entity == null ? null : await narrowedTo(asked.entity);
  const options = { ...asked, entity: entity?.id ?? null };
  const answer = (results: SearchResult[]): SearchResponse => ({ query, ...(entity ? { entity } : {}), results });

  const limit = options.limit ?? SEARCH_LIMIT;
  if (!query) {
    const filtered = options.from || options.to || options.kind || options.entity;
    return answer(filtered ? (await newest(options, limit)).map((row) => present(row, [{ text: row.text, hit: false }], "words")) : []);
  }

  const words = await byWords(query, options, limit);
  const meaning = await byMeaning(query, options, limit);

  // Reciprocal rank fusion: a moment near the top of either list ranks well.
  const scores = new Map<number, number>();
  words.forEach((row, rank) => scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (RRF_K + rank)));
  meaning.forEach((row, rank) => scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (RRF_K + rank)));

  const highlights = new Map(words.map((row) => [row.id, row.headline ? wholePassage(row.text, row.headline) : row.text]));
  const rows = new Map<number, Row>();
  for (const row of [...words, ...meaning]) if (!rows.has(row.id)) rows.set(row.id, row);

  const results = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]): SearchResult => {
      const row = rows.get(id)!;
      return present(row, fragments(highlights.get(id) ?? row.text), highlights.has(id) ? "words" : "meaning");
    });
  return answer(results);
}
