import type { AiCapability, ImportEstimate, LlmPass } from "@second-self/shared";
import { sql } from "kysely";
import { NotConfigured, ai } from "../ai";
import { EXTRACTION_SCHEMA, EXTRACTION_SCHEMA_WITH_BEFORE, EXTRACTION_SCHEMA_WITH_RECURRENCE, RESOLUTION_SCHEMA, SUMMARIES_SCHEMA } from "../ai/extraction-schemas";
import { MOMENTS_SCHEMA } from "../ai/schemas";
import { db, type Db } from "../db";
import { fetchRulebook, param, rulebookLabel } from "../domain/rulebooks";
import { monthSpendUsd, monthlyLimitUsd } from "../pipeline/budget";
import { splitSentences } from "../pipeline/sentences";

// What reading an import's entries with AI would cost, worked out from their
// text alone: no model is asked. It follows the batching of the passes
// (segment, extract, resolve, connect), ignores caching, and adds a margin.
//
// Once a pass has at least REAL_RUNS priced runs with the model and rules in
// force, what those really cost per character of entry text is used for it
// instead, with no margin added. (A pass that is often settled without a model,
// like resolve, is then priced as if it always asked: only runs that asked have
// a price.)

/** Added to what is worked out, not to what past runs really cost. */
const MARGIN = 1.3;
export const REAL_RUNS = 20;
/** Entries whose text is held in memory at once. */
const PAGE = 1_000;
/** Characters spoken in a second. */
const SPOKEN_CHARS = 15;
/** Bytes a second, low on purpose, for a recording or film whose length is not known. */
const UNKNOWN_LENGTH: Record<string, number> = { audio: 8_000, video: 250_000 };

type Paid = "segment" | "extract" | "resolve" | "embed" | "summary";

/** Dollars per token. */
interface Rate {
  model: string;
  input: number;
  output: number;
}

interface Rates {
  llm: Partial<Record<LlmPass, Rate>>;
  embed: Rate | null;
  /** Dollars per second of recording. */
  speech: number | null;
  /** Why reading cannot be offered, in a sentence. */
  reason: string | null;
  /** The same, when any of the entries has a recording still to be transcribed. */
  speechReason: string | null;
}

/** One model's dollars per unit, or null when any of these units has no price on file. */
function perUnit(model: string, unit: string): number | null {
  const million = ai.cost(model, { [unit]: 1e6 }); // by the million: cost() rounds
  return million === null ? null : million / 1e6;
}

/** The model for a capability as the pipeline would call it: its name, or why it cannot be used. */
function modelFor(capability: AiCapability, use?: LlmPass): { provider: string; model: string } | { problem: string } | null {
  const chosen = ai.choice(capability, { use });
  if (!chosen) return null;
  try {
    ai.for(capability, { use }); // throws when the model is named but its key is missing
  } catch (error) {
    if (error instanceof NotConfigured) return { problem: `${chosen.model || chosen.provider} is chosen but not set up, so old entries can't be read with it.` };
    throw error;
  }
  return chosen;
}

const noPrice = (model: string) => `The price of ${model} isn't on file, so spending on it can't be limited.`;

const DOES: Partial<Record<LlmPass, string>> = { segment: "split entries into moments", extract: "find the people and plans in them" };

/** What each model that would be asked costs, and whether every one of them can be asked and priced. */
function currentRates(): Rates {
  const rates: Rates = { llm: {}, embed: null, speech: null, reason: null, speechReason: null };
  const wrong = (reason: string) => void (rates.reason ??= reason);

  for (const use of ["segment", "extract", "resolve", "summary"] as const) {
    const chosen = modelFor("llm", use);
    if (!chosen) {
      if (DOES[use]) wrong(`No language model is set up to ${DOES[use]}.`);
      continue;
    }
    if ("problem" in chosen) {
      wrong(chosen.problem);
      continue;
    }
    const input = perUnit(chosen.model, "input_tokens");
    const output = perUnit(chosen.model, "output_tokens");
    // Claude also bills what it writes to and reads from its cache: without those prices a long entry's cost is unknown.
    const cached = chosen.provider !== "claude" || (perUnit(chosen.model, "cache_creation_input_tokens") !== null && perUnit(chosen.model, "cache_read_input_tokens") !== null);
    if (input === null || output === null || !cached) wrong(noPrice(chosen.model));
    else rates.llm[use] = { model: chosen.model, input, output };
  }

  const embedder = modelFor("embedding");
  if (embedder && "problem" in embedder) wrong(embedder.problem);
  else if (embedder) {
    const priced = embedder.model.replace(/@\d+$/, ""); // a Gemini model's name carries its vector size
    // gemini-embedding-001 reports no token count, so what it cost is never known.
    const input = embedder.provider === "gemini" && priced === "gemini-embedding-001" ? null : perUnit(priced, "input_tokens");
    if (input === null) wrong(noPrice(priced));
    else rates.embed = { model: embedder.model, input, output: 0 };
  }

  const speech = modelFor("speech_to_text");
  if (speech && "problem" in speech) rates.speechReason = speech.problem;
  else if (speech) {
    let second = perUnit(speech.model, "audio_seconds");
    if (speech.provider === "deepgram") {
      // Deepgram is asked to detect the language, which it bills at another price.
      const detecting = perUnit(`${speech.model}-multilingual`, "audio_seconds");
      second = second === null || detecting === null ? null : Math.max(second, detecting);
    }
    if (second === null) rates.speechReason = noPrice(speech.model);
    else rates.speech = second;
  }
  return rates;
}

/** Tokens, roughly: ordinary letters share one, and in other scripts each character may take its own. */
export function tokensOf(text: string): number {
  let ascii = 0;
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) < 128) ascii++;
  return ascii / 3.5 + (text.length - ascii);
}

interface Model {
  rates: Rates;
  /** Each pass's own cost for an entry, by what is in it. */
  price(shape: Shape): number;
}

/** What an entry holds, as far as its cost goes. */
interface Shape {
  chars: number;
  tokens: number;
  moments: number;
  /** Each input that is split on its own. */
  parts: { chars: number; tokens: number; sentences: number }[];
  /** Of recordings not transcribed yet. */
  seconds: number;
}

/** Dollars per character of entry text, from past runs, for each pass that has enough of them. */
async function realCosts(models: Partial<Record<Paid, string>>, labels: Record<Paid, string>, conn: Db): Promise<Partial<Record<Paid, number>>> {
  const { rows } = await sql<{ pass: string; step: string | null; model: string; rule_version: string; runs: number; cost: string; chars: string }>`
    WITH recent AS (
      SELECT entry_id, asset_id, pass, model, rule_version, cost_usd, CASE WHEN pass = 'connect' THEN input->>'step' END AS step
      FROM pipeline_runs
      WHERE status = 'succeeded' AND model IS NOT NULL AND cost_usd IS NOT NULL AND NOT (usage ? 'unpriced_calls')
        AND rule_version = ANY(${[...new Set(Object.values(labels))]})
      ORDER BY id DESC LIMIT 3000
    )
    SELECT pass, step, model, rule_version, count(*) AS runs, sum(cost_usd) AS cost, sum(said.chars) AS chars
    FROM recent JOIN LATERAL (
      SELECT sum(length(text)) AS chars FROM transcripts
      WHERE transcripts.entry_id = recent.entry_id AND current AND (recent.asset_id IS NULL OR transcripts.asset_id = recent.asset_id)
    ) said ON said.chars > 0
    GROUP BY pass, step, model, rule_version
  `.execute(conn);

  const real: Partial<Record<Paid, number>> = {};
  for (const paid of Object.keys(models) as Paid[]) {
    // OpenAI answers with the dated name of the model it was asked for.
    const mine = rows.filter((row) => row.rule_version === labels[paid] && row.model.replace(/-\d{4}-\d{2}-\d{2}$/, "") === models[paid] && (row.step === null || row.step === (paid === "embed" ? "embed" : "summaries")));
    const sum = (read: (row: (typeof rows)[number]) => unknown) => mine.reduce((total, row) => total + Number(read(row)), 0);
    if (sum((row) => row.runs) >= REAL_RUNS) real[paid] = sum((row) => row.cost) / sum((row) => row.chars);
  }
  return real;
}

async function costModel(conn: Db): Promise<Model> {
  const rates = currentRates();
  const segment = await fetchRulebook("segment", null, conn);
  const extract = await fetchRulebook("extract", null, conn);
  const resolve = await fetchRulebook("resolve", null, conn);
  const connect = await fetchRulebook("connect", null, conn);

  const asked = (instructions: string, schema: object) => tokensOf(instructions) + tokensOf(JSON.stringify(schema));
  const extraction = param<boolean>(extract, "recurrence", false) ? EXTRACTION_SCHEMA_WITH_RECURRENCE : param<boolean>(extract, "when_before", false) ? EXTRACTION_SCHEMA_WITH_BEFORE : EXTRACTION_SCHEMA;
  const fixed = {
    segment: asked(segment.instructions, MOMENTS_SCHEMA),
    extract: asked(extract.instructions, extraction),
    resolve: asked(resolve.instructions, RESOLUTION_SCHEMA),
    summary: asked(param(connect, "summary_instructions", ""), SUMMARIES_SCHEMA),
  };
  const minChars = param(segment, "min_chars_to_split", 240);
  const sentencesACall = param(segment, "window_sentences", 160);
  const momentsACall = param(extract, "window_moments", 24);
  // A stretch closes before the moment that would overfill it, so on average it holds a little less than the most.
  const charsACall = param(extract, "window_chars", 9000) - 700;

  const { segment: splitter, extract: reader, resolve: matcher, summary: writer } = rates.llm;
  const embedder = rates.embed;
  const connectLabel = rulebookLabel(connect);
  const real = await realCosts(
    { ...(splitter && { segment: splitter.model }), ...(reader && { extract: reader.model }), ...(matcher && { resolve: matcher.model }), ...(embedder && { embed: embedder.model }), ...(writer && { summary: writer.model }) },
    { segment: rulebookLabel(segment), extract: rulebookLabel(extract), resolve: rulebookLabel(resolve), embed: connectLabel, summary: connectLabel },
    conn,
  );

  return {
    rates,
    price(shape) {
      let usd = shape.seconds * (rates.speech ?? 0) * MARGIN;
      const add = (pass: Paid, rate: Rate | null | undefined, chars: number, input: number, output: number) => {
        if (rate) usd += real[pass] !== undefined ? real[pass] * chars : (input * rate.input + output * rate.output) * MARGIN;
      };
      for (const part of shape.parts) {
        if (part.chars < minChars || part.sentences <= 1) continue; // one moment, and no model
        const calls = Math.ceil(part.sentences / sentencesACall);
        // Its share of the entry's moments: what the model answers with grows with how many it finds.
        const moments = shape.moments * (part.chars / shape.chars);
        add("segment", splitter, part.chars, calls * fixed.segment + part.tokens + 3 * part.sentences, 25 * moments + 20 * calls);
      }
      if (shape.chars === 0) return usd;
      const stretches = Math.max(Math.ceil(shape.moments / momentsACall), Math.ceil(shape.chars / charsACall));
      add("extract", reader, shape.chars, stretches * fixed.extract + shape.tokens + 5 * shape.moments, 280 * shape.moments);
      add("resolve", matcher, shape.chars, fixed.resolve + 750, 200);
      add("embed", embedder, shape.chars, 1.2 * shape.tokens, 0);
      add("summary", writer, shape.chars, fixed.summary + 0.5 * 560, 0.5 * 130);
      return usd;
    },
  };
}

/** What each of these entries holds, a thousand at a time. A picture's own page is never read, so it costs nothing. */
async function shapesOf(ids: number[], conn: Db): Promise<Map<number, Shape>> {
  const shapes = new Map<number, Shape>();
  for (let start = 0; start < ids.length; start += PAGE) {
    const page = ids.slice(start, start + PAGE);
    for (const id of page) shapes.set(id, { chars: 0, tokens: 0, moments: 0, parts: [], seconds: 0 });

    // Each asked for by entry and matched here: joined in the database, a table that has just grown by thousands is matched slowly.
    const inputs = await conn
      .selectFrom("assets")
      .select(["id", "entry_id", "kind", "body", "duration_ms"])
      .where("entry_id", "in", page)
      .where((eb) => eb.or([eb("kind", "!=", "image"), eb("role", "=", "addition")]))
      .execute();
    const transcripts = await conn.selectFrom("transcripts").select(["asset_id", "text"]).where("entry_id", "in", page).where("current", "=", true).execute();
    const texts = new Map(transcripts.map((transcript) => [transcript.asset_id, transcript.text]));
    const unknown = inputs.filter((input) => (input.kind === "audio" || input.kind === "video") && input.duration_ms === null && !texts.has(input.id)).map((input) => input.id);
    const files = unknown.length > 0 ? await conn.selectFrom("files").select(["asset_id", "byte_size"]).where("asset_id", "in", unknown).where("role", "=", "original").execute() : [];
    const sizes = new Map(files.map((file) => [file.asset_id, file.byte_size]));
    const split = await conn.selectFrom("moments").select(["entry_id", (eb) => eb.fn.countAll<number>().as("moments")]).where("entry_id", "in", page).where("active", "=", true).groupBy("entry_id").execute();
    const known = new Map(split.map((row) => [row.entry_id, Number(row.moments)]));

    const unsplit = new Map<number, number>();
    for (const input of inputs) {
      const shape = shapes.get(input.entry_id)!;
      const text = texts.get(input.id) ?? (input.kind === "text" ? input.body : null);
      if (text !== null) {
        const tokens = tokensOf(text);
        shape.parts.push({ chars: text.length, tokens, sentences: splitSentences(text).length });
        if (!known.has(input.entry_id)) unsplit.set(input.entry_id, (unsplit.get(input.entry_id) ?? 0) + Math.ceil(text.length / 350));
      } else if (input.kind !== "image") {
        const seconds = input.duration_ms !== null ? input.duration_ms / 1000 : (sizes.get(input.id) ?? 0) / UNKNOWN_LENGTH[input.kind]!;
        const chars = Math.ceil(seconds * SPOKEN_CHARS);
        shape.seconds += seconds;
        shape.parts.push({ chars, tokens: chars / 3.5, sentences: Math.ceil(chars / 80) });
        unsplit.set(input.entry_id, (unsplit.get(input.entry_id) ?? 0) + Math.ceil(chars / 350));
      }
    }
    for (const id of page) {
      const shape = shapes.get(id)!;
      for (const part of shape.parts) {
        shape.chars += part.chars;
        shape.tokens += part.tokens;
      }
      shape.moments = (known.get(id) ?? 0) + (unsplit.get(id) ?? 0);
    }
  }
  return shapes;
}

/** What reading each of these entries would cost, and why it cannot be offered, if so. */
export async function estimateEntries(ids: number[], conn: Db = db()): Promise<{ usd: Map<number, number>; reason: string | null }> {
  const model = await costModel(conn);
  const usd = new Map<number, number>();
  let recordings = false;
  for (const [id, shape] of await shapesOf(ids, conn)) {
    usd.set(id, Math.round(model.price(shape) * 1e6) / 1e6);
    recordings ||= shape.seconds > 0;
  }
  return { usd, reason: model.rates.reason ?? (recordings ? model.rates.speechReason : null) };
}

/** What is left of this month's model budget, or null when there is none. */
export async function monthLeftUsd(): Promise<number | null> {
  const limit = monthlyLimitUsd();
  return limit === null ? null : Math.max(0, Math.round((limit - (await monthSpendUsd())) * 1e6) / 1e6);
}

/** The import's own entries that may be read and have not been: those that failed included, those under way not. */
export async function unreadEntries(importId: number, conn: Db = db()): Promise<{ item_id: number; entry_id: number; year: number }[]> {
  const rows = await conn
    .selectFrom("import_items")
    .innerJoin("entries", "entries.id", "import_items.entry_id")
    .select(["import_items.id as item_id", "entries.id as entry_id", "entries.occurred_on"])
    .where("import_items.import_id", "=", importId)
    .where("import_items.status", "=", "saved")
    .where((eb) => eb.or([eb("import_items.read_status", "is", null), eb("import_items.read_status", "in", ["waiting", "failed"])]))
    .where("entries.ai_mode", "in", ["off", "quiet"])
    .where("entries.archived_at", "is", null)
    .execute();
  return rows.map((row) => ({ item_id: row.item_id, entry_id: row.entry_id, year: Number(row.occurred_on.slice(0, 4)) }));
}

export async function estimateImport(importId: number): Promise<ImportEstimate> {
  const unread = await unreadEntries(importId);
  const { usd, reason } = await estimateEntries(unread.map((entry) => entry.entry_id));
  const years = new Map<number, { year: number; entries: number; estimate_usd: number }>();
  for (const { entry_id, year } of unread) {
    const row = years.get(year) ?? { year, entries: 0, estimate_usd: 0 };
    row.entries += 1;
    row.estimate_usd += usd.get(entry_id)!;
    years.set(year, row);
  }
  return {
    years: [...years.values()].map((row) => ({ ...row, estimate_usd: Math.round(row.estimate_usd * 1e6) / 1e6 })).sort((a, b) => b.year - a.year),
    available: reason === null,
    reason,
    month_left_usd: await monthLeftUsd(),
  };
}
