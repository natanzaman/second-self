import { AiError, TransientError, ai } from "../ai";
import { MOMENTS_SCHEMA } from "../ai/schemas";
import { db } from "../db";
import type { PipelineRunRow, Rulebook, TranscriptRow } from "../db/schema";
import { param } from "../domain/rulebooks";
import { squish } from "../domain/text";
import { timeRangeFor } from "../domain/transcripts";
import { BudgetReached } from "./budget";
import { recordRun, totalCost, type PassContext } from "./pass";
import { splitSentences, type Sentence } from "./sentences";

// Pass 2. Splits one transcript into moments. A language model decides where
// the subject changes; a rule-based splitter is the fallback, so an entry is
// always segmented even with no model configured.

interface Span {
  first: number;
  last: number;
  label: string | null;
}

interface Plan {
  spans: Span[];
  method: "empty" | "single" | "rules" | "model";
  fallback_reason?: string;
  /** Split by the rules only because the month's budget was used up: a later run splits it by the model. */
  for_budget?: boolean;
  /** Split by the rules because no model may read the entry: split by the model if it is read with AI later. */
  without_model?: boolean;
  provider?: string;
  model?: string;
  usage?: Record<string, number>;
  cost_usd?: number | null;
}

export async function segment(transcript: TranscriptRow, context: PassContext, options: { withoutModel?: boolean } = {}): Promise<PipelineRunRow> {
  const sentences = splitSentences(transcript.text);
  const input = {
    transcript_id: transcript.id,
    transcript_version: transcript.version,
    source: transcript.source,
    text: transcript.text,
    sentences: sentences.length,
  };

  return recordRun(context, { pass: "segment", entryId: transcript.entry_id, assetId: transcript.asset_id, input }, async (run, rulebook) => {
    const plan = await planMoments(sentences, transcript, rulebook, options.withoutModel ?? false);
    const moments = plan.spans.map((span) => {
      const startChar = sentences[span.first]!.start_char;
      const endChar = sentences[span.last]!.end_char;
      const [startMs, endMs] = timeRangeFor(transcript, startChar, endChar);
      return { start_char: startChar, end_char: endChar, start_ms: startMs, end_ms: endMs, text: transcript.text.slice(startChar, endChar), label: span.label };
    });

    // Derived data is rebuilt, never erased: old moments step aside for new ones.
    await db()
      .transaction()
      .execute(async (tx) => {
        await tx.updateTable("moments").set({ active: false, superseded_at: new Date() }).where("asset_id", "=", transcript.asset_id).where("active", "=", true).execute();
        for (const [position, moment] of moments.entries()) {
          await tx
            .insertInto("moments")
            .values({ ...moment, entry_id: transcript.entry_id, asset_id: transcript.asset_id, transcript_id: transcript.id, pipeline_run_id: run.id, position })
            .execute();
        }
      });

    const output: Record<string, unknown> = { method: plan.method };
    if (plan.fallback_reason) output.fallback_reason = plan.fallback_reason;
    if (plan.without_model) output.without_model = true;
    if (plan.for_budget) {
      output.for_budget = true;
      context.onBudgetReached?.(plan.fallback_reason!);
    }
    output.moments = moments.map(({ start_char, end_char, start_ms, end_ms, label }) => ({ start_char, end_char, start_ms, end_ms, label }));
    return { output, provider: plan.provider ?? null, model: plan.model ?? null, usage: plan.usage ?? {}, cost_usd: plan.cost_usd ?? null };
  });
}

async function planMoments(sentences: Sentence[], transcript: TranscriptRow, rulebook: Rulebook, withoutModel: boolean): Promise<Plan> {
  if (sentences.length === 0) return { spans: [], method: "empty" };
  if (transcript.text.length < param(rulebook, "min_chars_to_split", 240) || sentences.length === 1) {
    return { spans: [{ first: 0, last: sentences.length - 1, label: null }], method: "single" };
  }
  if (withoutModel) return { spans: byRules(sentences, transcript, rulebook), method: "rules", without_model: true };
  if (!ai.available("llm", { use: "segment" })) return { spans: byRules(sentences, transcript, rulebook), method: "rules" };

  try {
    return await byModel(sentences, rulebook);
  } catch (error) {
    // Over this month's budget the rules split the entry, so it is still captured; the run says why.
    if (error instanceof BudgetReached) return { spans: byRules(sentences, transcript, rulebook), method: "rules", fallback_reason: error.message, for_budget: true };
    if (error instanceof TransientError || !(error instanceof AiError)) throw error;
    // A model failure never blocks an entry: fall back to the rules and say so.
    return { spans: byRules(sentences, transcript, rulebook), method: "rules", fallback_reason: error.message };
  }
}

async function byModel(sentences: Sentence[], rulebook: Rulebook): Promise<Plan> {
  const llm = ai.for("llm", { use: "segment" });
  const window = param(rulebook, "window_sentences", 160);
  const spans: Span[] = [];
  const usage: Record<string, number> = {};
  const costs: (number | null)[] = [];
  let provider = llm.provider;
  let model = llm.model;

  const reuse = sentences.length > window; // the same instructions go out with every window
  for (let base = 0; base < sentences.length; base += window) {
    const slice = sentences.slice(base, base + window);
    const numbered = slice.map((sentence, index) => `${index + 1}. ${sentence.text}`).join("\n");
    const result = await llm.json({ instructions: rulebook.instructions, input: numbered, schema: MOMENTS_SCHEMA, ...(reuse && { reuse }) });
    for (const span of validate(result.data.moments, slice.length)) spans.push({ first: span.first + base, last: span.last + base, label: span.label });
    for (const [key, value] of Object.entries(result.usage)) usage[key] = (usage[key] ?? 0) + Math.trunc(Number(value) || 0);
    costs.push(result.cost_usd);
    provider = result.provider;
    model = result.model;
  }
  return { spans, method: "model", provider, model, usage, cost_usd: totalCost(costs) };
}

/** The model's grouping must cover every sentence exactly once, in order. */
function validate(moments: unknown, count: number): Span[] {
  let expected = 1;
  const spans = (Array.isArray(moments) ? moments : []).map((moment: { first_sentence?: unknown; last_sentence?: unknown; label?: unknown }) => {
    const first = Math.trunc(Number(moment.first_sentence) || 0);
    const last = Math.trunc(Number(moment.last_sentence) || 0);
    if (first !== expected || last < first) throw new AiError("The model's moments skipped or repeated sentences");

    expected = last + 1;
    const label = squish(String(moment.label ?? ""));
    return { first: first - 1, last: last - 1, label: (label.length > 120 ? `${label.slice(0, 117)}...` : label) || null };
  });
  if (expected !== count + 1) throw new AiError("The model's moments did not cover the whole entry");
  return spans;
}

function byRules(sentences: Sentence[], transcript: TranscriptRow, rulebook: Rulebook): Span[] {
  const pauseMs = param(rulebook, "pause_ms", 2500);
  const maxSentences = param(rulebook, "max_sentences", 6);
  const maxChars = param(rulebook, "max_chars", 700);
  const spans: Span[] = [];
  let first = 0;

  sentences.forEach((sentence, index) => {
    if (index === 0) return;
    const previous = sentences[index - 1]!;
    const size = index - first;
    const chars = previous.end_char - sentences[first]!.start_char;
    if (sentence.paragraph_start || size >= maxSentences || chars >= maxChars || pause(transcript, previous, sentence, pauseMs)) {
      spans.push({ first, last: index - 1, label: null });
      first = index;
    }
  });
  spans.push({ first, last: sentences.length - 1, label: null });
  return spans;
}

function pause(transcript: TranscriptRow, previous: Sentence, sentence: Sentence, pauseMs: number): boolean {
  const [, ended] = timeRangeFor(transcript, previous.start_char, previous.end_char);
  const [started] = timeRangeFor(transcript, sentence.start_char, sentence.end_char);
  return ended !== null && started !== null && started - ended >= pauseMs;
}
