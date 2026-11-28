import type { EntryKind, SearchResult } from "@second-self/shared";
import { sql, type RawBuilder } from "kysely";
import { AiError, ai } from "../ai";
import { db, vector } from "../db";

// Search over moments. Matching words always works; when an embedding model is
// configured, moments that mean something similar are found too, and the two
// rankings are blended.

const OPEN = "\u0001";
const CLOSE = "\u0002";
const LIMIT = 40;
const RRF_K = 60;

export interface SearchOptions {
  from?: string | null;
  to?: string | null;
  kind?: string | null;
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
  return sql.join(conditions, sql` AND `);
}

async function byWords(query: string, options: SearchOptions, limit: number): Promise<Row[]> {
  const headline = `StartSel=${OPEN}, StopSel=${CLOSE}, MaxFragments=2, MinWords=8, MaxWords=32, FragmentDelimiter= … `;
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

export async function search(rawQuery: unknown, options: SearchOptions = {}): Promise<{ query: string; results: SearchResult[] }> {
  const query = String(rawQuery ?? "").replace(/\s+/g, " ").trim();
  if (!query) return { query, results: [] };

  const limit = options.limit ?? LIMIT;
  const words = await byWords(query, options, limit);
  const meaning = await byMeaning(query, options, limit);

  // Reciprocal rank fusion: a moment near the top of either list ranks well.
  const scores = new Map<number, number>();
  words.forEach((row, rank) => scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (RRF_K + rank)));
  meaning.forEach((row, rank) => scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (RRF_K + rank)));

  const highlights = new Map(words.map((row) => [row.id, row.headline ?? row.text]));
  const rows = new Map<number, Row>();
  for (const row of [...words, ...meaning]) if (!rows.has(row.id)) rows.set(row.id, row);

  const results = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]): SearchResult => {
      const row = rows.get(id)!;
      return {
        id: row.id,
        position: row.position,
        start_char: row.start_char,
        end_char: row.end_char,
        start_ms: row.start_ms,
        end_ms: row.end_ms,
        text: row.text,
        label: row.label,
        highlight: fragments(highlights.get(id) ?? row.text),
        matched: highlights.has(id) ? "words" : "meaning",
        input_id: row.asset_id,
        entry: { id: row.entry_id, kind: row.entry_kind as EntryKind, occurred_on: row.occurred_on, occurred_at: row.occurred_at ? row.occurred_at.toISOString() : null },
      };
    });
  return { query, results };
}
