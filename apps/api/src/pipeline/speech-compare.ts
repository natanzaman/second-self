import { diffArrays } from "diff";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parse } from "yaml";
import type { SpeechToText, Transcription } from "../ai/types";
import { db } from "../db";
import type { Rulebook } from "../db/schema";
import { findFile } from "../domain/files";
import { param, rulebookDirectory } from "../domain/rulebooks";
import { tokens } from "../domain/text-alignment";
import { CHUNK_SECONDS, durationMs, withAudioTrack, withSpeechChunks } from "../media";
import { storage } from "../storage";
import { totalCost } from "./pass";
import { assembleSpeech } from "./speech-text";

// Benchmarking speech services on the owner's own recordings: the same audio
// through each service, prepared and read exactly as the normalize pass does,
// side by side. Nothing in the journal is changed; the reports are written to a
// folder of their own (by default apps/api/tmp/speech-compare, which git ignores).

export type Rules = Pick<Rulebook, "params"> & { version: number };

/** A service to compare, or one that could not be set up (no key) and why. */
export type Candidate = { name: string; speech: SpeechToText } | { name: string; error: string };

export interface CompareOptions {
  file: string;
  /** Names the report folder; the file's own name by default. */
  label?: string;
  providers: Candidate[];
  /** A hand-corrected transcript of the same audio. */
  reference?: string;
  rules: Rules;
  outDir: string;
  now?: Date;
}

export interface WordErrors {
  substitutions: number;
  deletions: number;
  insertions: number;
  reference_words: number;
  /** (substitutions + deletions + insertions) / reference words, three places. */
  rate: number;
  /** Each word of the transcript, and whether it matched the reference. */
  words: { text: string; start: number; stop: number; correct: boolean }[];
}

export interface ProviderReport {
  name: string;
  ok: boolean;
  error?: string;
  provider?: string;
  model?: string;
  whole_file?: boolean;
  requests?: number;
  text?: string;
  word_count?: number;
  flagged?: { text: string; confidence: number | null; reason: string; start_char: number }[];
  /** Time taken, from sending the audio to having the transcript. */
  elapsed_ms?: number;
  audio_seconds?: number;
  cost_usd?: number | null;
  language?: string | null;
  wer?: Omit<WordErrors, "words">;
  /** Whether the words flagged as unsure were the wrong ones. */
  confidence_check?: { flagged_words: number; flagged_wrong: number; wrong_words: number; wrong_flagged: number };
}

export interface CompareReport {
  file: string;
  created_at: string;
  rules: string;
  audio_seconds: number | null;
  reference_words: number | null;
  providers: ProviderReport[];
  /** Where each pair of transcripts differs, word by word (case and punctuation aside). */
  differences: { a: string; b: string; differing_places: number; places: { word: number; a: string; b: string }[] }[];
}

/** The newest normalize rulebook, read from its file, so the comparison needs no database. */
export function normalizeRules(directory = path.join(rulebookDirectory(), "normalize")): Rules {
  const versions = readdirSync(directory)
    .map((name) => /^v(\d+)\.yml$/.exec(name)?.[1])
    .filter((version): version is string => !!version)
    .map(Number)
    .sort((a, b) => a - b);
  const version = versions.at(-1);
  if (!version) throw new Error(`No normalize rulebook in ${directory}`);
  const data = (parse(readFileSync(path.join(directory, `v${version}.yml`), "utf8")) ?? {}) as { params?: Record<string, unknown> };
  return { version, params: data.params ?? {} };
}

/**
 * Hands `work` a local copy of a stored input's recording (its seekable audio
 * copy when there is one, otherwise the original). Only reads.
 */
export async function inputAudio<T>(assetId: number, work: (file: string, label: string) => Promise<T>): Promise<T> {
  const asset = await db().selectFrom("assets").select(["id"]).where("id", "=", assetId).executeTakeFirst();
  if (!asset) throw new Error(`There is no input ${assetId}`);
  const file = (await findFile(asset.id, "audio_track")) ?? (await findFile(asset.id, "original"));
  if (!file) throw new Error(`Input ${assetId} has no recording`);
  return storage().withLocalFile(file.key, (local) => work(local, `input-${asset.id}`));
}

export async function compareSpeech(options: CompareOptions): Promise<{ json: string; text: string; report: CompareReport }> {
  const now = options.now ?? new Date();
  const label = (options.label ?? path.basename(options.file, path.extname(options.file))).replace(/[^\w.-]+/g, "-");
  const reference = options.reference?.trim() ? options.reference : null;

  // The same preparation as the pipeline: one seekable audio copy, then whole or in chunks.
  const { audioMs, reports } = await withAudioTrack(options.file, async (audio) => {
    const audioMs = await durationMs(audio);
    const reports: ProviderReport[] = [];
    for (const candidate of options.providers) {
      reports.push("error" in candidate ? { name: candidate.name, ok: false, error: candidate.error } : await run(candidate.name, candidate.speech, audio, options.rules, reference));
    }
    return { audioMs, reports };
  });

  const report: CompareReport = {
    file: path.basename(options.file),
    created_at: now.toISOString(),
    rules: `normalize@${options.rules.version}`,
    audio_seconds: audioMs === null ? null : audioMs / 1000,
    reference_words: reference === null ? null : comparable(reference).length,
    providers: reports,
    differences: differences(reports),
  };

  const folder = path.join(options.outDir, `${now.toISOString().slice(0, 19).replaceAll(":", "-")}-${label}`);
  mkdirSync(folder, { recursive: true });
  const json = path.join(folder, "compare.json");
  const text = path.join(folder, "compare.txt");
  writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(text, readable(report));
  return { json, text, report };
}

async function run(name: string, speech: SpeechToText, audio: string, rules: Rules, reference: string | null): Promise<ProviderReport> {
  const whole = param<boolean>(rules, "speech_whole_file", false) === true && speech.wholeFiles === true;
  const started = performance.now();
  try {
    const pieces: { offset_ms: number; result: Transcription }[] = [];
    if (whole) {
      pieces.push({ offset_ms: 0, result: await speech.transcribe(audio, { contentType: "audio/mp4" }) });
    } else {
      await withSpeechChunks(audio, param(rules, "speech_chunk_seconds", CHUNK_SECONDS), async (chunks) => {
        for (const chunk of chunks) pieces.push({ offset_ms: chunk.offset_ms, result: await speech.transcribe(chunk.path, { contentType: "audio/mpeg" }) });
      });
    }
    const elapsed = Math.round(performance.now() - started);
    const { text, uncertain } = assembleSpeech(pieces, rules);
    const results = pieces.map((piece) => piece.result);

    const report: ProviderReport = {
      name,
      ok: true,
      provider: results[0]?.provider ?? speech.provider,
      model: results[0]?.model ?? speech.model,
      whole_file: whole,
      requests: pieces.length,
      text,
      word_count: tokens(text).length,
      flagged: uncertain.map((span) => ({ text: span.text, confidence: span.confidence ?? null, reason: span.reason, start_char: span.start_char })),
      elapsed_ms: elapsed,
      audio_seconds: Math.round(results.reduce((sum, result) => sum + (result.usage.audio_seconds ?? 0), 0) * 100) / 100,
      cost_usd: totalCost(results.map((result) => result.cost_usd)),
      language: results[0]?.language ?? null,
    };

    if (reference !== null) {
      const { words, ...wer } = wordErrors(reference, text);
      report.wer = wer;
      const flagged = (word: { start: number; stop: number }) => uncertain.some((span) => word.start < span.end_char && word.stop > span.start_char);
      report.confidence_check = {
        flagged_words: words.filter(flagged).length,
        flagged_wrong: words.filter((word) => flagged(word) && !word.correct).length,
        wrong_words: words.filter((word) => !word.correct).length,
        wrong_flagged: words.filter((word) => !word.correct && flagged(word)).length,
      };
    }
    return report;
  } catch (error) {
    // The app's own provider errors name only a status, never content.
    return { name, ok: false, error: error instanceof Error ? error.message : String(error), elapsed_ms: Math.round(performance.now() - started), whole_file: whole };
  }
}

/** A word as compared: lower case, letters, digits and inner apostrophes only. */
function comparable(text: string): { text: string; start: number; stop: number; key: string }[] {
  return tokens(text)
    .map((token) => ({
      text: token.word,
      start: token.start,
      stop: token.stop,
      key: token.word.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}']+/gu, "").replace(/^'+|'+$/g, ""),
    }))
    .filter((token) => token.key);
}

/** Runs of changed words, as pairs of (removed, added) counts with where they start. */
function changes(a: string[], b: string[]): { atA: number; atB: number; removed: number; added: number; same: number }[] {
  const runs: { atA: number; atB: number; removed: number; added: number; same: number }[] = [];
  let atA = 0;
  let atB = 0;
  for (const change of diffArrays(a, b)) {
    const count = change.value.length;
    if (!change.added && !change.removed) {
      runs.push({ atA, atB, removed: 0, added: 0, same: count });
      atA += count;
      atB += count;
      continue;
    }
    const last = runs.at(-1);
    const open = last && last.same === 0 ? last : null;
    const target = open ?? { atA, atB, removed: 0, added: 0, same: 0 };
    if (!open) runs.push(target);
    if (change.removed) {
      target.removed += count;
      atA += count;
    } else {
      target.added += count;
      atB += count;
    }
  }
  return runs;
}

/**
 * Word error rate of `hypothesis` against `reference`, from a word diff:
 * neighbouring removed and added runs pair off as substitutions, the rest are
 * deletions and insertions.
 */
export function wordErrors(reference: string, hypothesis: string): WordErrors {
  const truth = comparable(reference);
  const heard = comparable(hypothesis);
  const correct = new Array<boolean>(heard.length).fill(false);
  let substitutions = 0;
  let deletions = 0;
  let insertions = 0;
  for (const run of changes(truth.map((word) => word.key), heard.map((word) => word.key))) {
    if (run.same > 0) {
      for (let i = 0; i < run.same; i += 1) correct[run.atB + i] = true;
      continue;
    }
    const paired = Math.min(run.removed, run.added);
    substitutions += paired;
    deletions += run.removed - paired;
    insertions += run.added - paired;
  }
  const errors = substitutions + deletions + insertions;
  return {
    substitutions,
    deletions,
    insertions,
    reference_words: truth.length,
    rate: truth.length === 0 ? (heard.length === 0 ? 0 : 1) : Math.round((errors / truth.length) * 1000) / 1000,
    words: heard.map((word, index) => ({ text: word.text, start: word.start, stop: word.stop, correct: correct[index]! })),
  };
}

function differences(reports: ProviderReport[]): CompareReport["differences"] {
  const done = reports.filter((report) => report.ok && report.text !== undefined);
  const pairs: CompareReport["differences"] = [];
  for (let i = 0; i < done.length; i += 1) {
    for (let j = i + 1; j < done.length; j += 1) {
      const a = comparable(done[i]!.text!);
      const b = comparable(done[j]!.text!);
      const places = changes(a.map((word) => word.key), b.map((word) => word.key))
        .filter((run) => run.same === 0)
        .map((run) => ({
          word: run.atA,
          a: a.slice(run.atA, run.atA + run.removed).map((word) => word.text).join(" "),
          b: b.slice(run.atB, run.atB + run.added).map((word) => word.text).join(" "),
        }));
      pairs.push({ a: done[i]!.name, b: done[j]!.name, differing_places: places.length, places });
    }
  }
  return pairs;
}

function readable(report: CompareReport): string {
  const lines: string[] = [
    `Speech comparison: ${report.file}`,
    `Made ${report.created_at} under ${report.rules}. Audio: ${report.audio_seconds === null ? "unknown length" : `${report.audio_seconds.toFixed(1)} s`}.`,
    report.reference_words === null ? "No reference transcript was given." : `Reference transcript: ${report.reference_words} words.`,
    "",
  ];
  const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
  for (const provider of report.providers) {
    lines.push(`== ${provider.name}${provider.model ? ` (${provider.provider}:${provider.model})` : ""} ==`);
    if (!provider.ok) {
      lines.push(`Failed: ${provider.error}`, "");
      continue;
    }
    lines.push(
      `Time taken: ${((provider.elapsed_ms ?? 0) / 1000).toFixed(1)} s in ${provider.requests} request${provider.requests === 1 ? "" : "s"} (${provider.whole_file ? "whole file" : "in chunks"}). Audio billed: ${provider.audio_seconds} s. Cost: ${provider.cost_usd === null || provider.cost_usd === undefined ? "unknown" : `$${provider.cost_usd.toFixed(6)}`}.`,
      `Words: ${provider.word_count}. Flagged as unsure: ${provider.flagged!.length}.`,
    );
    if (provider.wer) {
      const wer = provider.wer;
      lines.push(`Word error rate: ${percent(wer.rate)} (${wer.substitutions} substituted, ${wer.deletions} missing, ${wer.insertions} extra, of ${wer.reference_words} reference words).`);
    }
    if (provider.confidence_check) {
      const check = provider.confidence_check;
      lines.push(`Flagged words that were wrong: ${check.flagged_wrong} of ${check.flagged_words}. Wrong words that were flagged: ${check.wrong_flagged} of ${check.wrong_words}.`);
    }
    for (const flag of provider.flagged!) lines.push(`  flagged: "${flag.text}" (${flag.confidence ?? "no score"})`);
    lines.push("Text:", ...provider.text!.split("\n").map((line) => `  ${line}`), "");
  }
  if (report.differences.length > 0) {
    lines.push("== Where the transcripts differ ==");
    for (const pair of report.differences) {
      lines.push(`${pair.a} | ${pair.b}: ${pair.differing_places} place${pair.differing_places === 1 ? "" : "s"}`);
      for (const place of pair.places) lines.push(`  at word ${place.word + 1}: ${place.a || "(nothing)"} | ${place.b || "(nothing)"}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
