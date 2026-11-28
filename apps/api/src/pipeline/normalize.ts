import { stat } from "node:fs/promises";
import { AiError, TransientError, ai, type SpeechSegment, type Transcription } from "../ai";
import { db } from "../db";
import type { AssetRow, PipelineRunRow, Rulebook, TimingSpan, UncertainSpan } from "../db/schema";
import { attachDerivedFile, findFile } from "../domain/files";
import { param } from "../domain/rulebooks";
import { tokens } from "../domain/text-alignment";
import { appendTranscript } from "../domain/transcripts";
import { CHUNK_SECONDS, MediaError, durationMs, withAudioTrack, withModelImage, withSpeechChunks } from "../media";
import { storage } from "../storage";
import { MissingFile } from "../storage/local";
import { recordRun, totalCost, type Outcome, type PassContext } from "./pass";

// Pass 1. Turns one raw input into a transcript version. The raw input is only
// ever read; the result is appended as a new machine transcript.

/** Failures that belong to this one input: reported on it, never retried. */
export function isInputFailure(error: unknown): boolean {
  return (error instanceof AiError && !(error instanceof TransientError)) || error instanceof MediaError || error instanceof MissingFile;
}

async function setAssetStatus(asset: AssetRow, status: string, detail: string | null = null): Promise<void> {
  await db().updateTable("assets").set({ status, status_detail: detail, updated_at: new Date() }).where("id", "=", asset.id).execute();
}

export async function normalize(asset: AssetRow, context: PassContext): Promise<PipelineRunRow> {
  await setAssetStatus(asset, "processing");
  try {
    const run = await recordRun(context, { pass: "normalize", entryId: asset.entry_id, assetId: asset.id, input: await describe(asset) }, (row, rulebook) => {
      switch (asset.kind) {
        case "text":
          return normalizeText(asset, row);
        case "image":
          return normalizeImage(asset, row, rulebook);
        default:
          return normalizeRecording(asset, row, rulebook);
      }
    });
    await setAssetStatus(asset, "transcribed");
    return run;
  } catch (error) {
    if (error instanceof TransientError) await setAssetStatus(asset, "stored");
    else if (isInputFailure(error)) await setAssetStatus(asset, "failed", (error as Error).message);
    throw error;
  }
}

async function describe(asset: AssetRow): Promise<Record<string, unknown>> {
  const file = await findFile(asset.id, "original");
  if (!file) return { asset_id: asset.id, kind: asset.kind, characters: (asset.body ?? "").length };
  return { asset_id: asset.id, kind: asset.kind, filename: file.filename, content_type: file.content_type, byte_size: file.byte_size, checksum: file.checksum };
}

async function normalizeText(asset: AssetRow, run: PipelineRunRow): Promise<Outcome> {
  const text = clean(asset.body ?? "");
  await appendTranscript({ asset, source: "typed", text, pipelineRunId: run.id, reviewed: true });
  return { output: { text } };
}

// A browser recording is often a stream with no duration or seek index, and
// video in the first version is audio with a picture attached. Either way a
// small, seekable audio copy is made once, kept beside the original for
// playback on any device, and the transcription is made from it.
async function normalizeRecording(asset: AssetRow, run: PipelineRunRow, rulebook: Rulebook): Promise<Outcome> {
  let track = await findFile(asset.id, "audio_track");
  if (!track) {
    const original = await findFile(asset.id, "original");
    if (!original) throw new MissingFile(`asset-${asset.id}`);
    track = await storage().withLocalFile(original.key, (source) =>
      withAudioTrack(source, async (audio) => attachDerivedFile(asset.id, "audio_track", audio, `audio-${asset.id}.m4a`, "audio/mp4", (await stat(audio)).size)),
    );
  }
  return storage().withLocalFile(track.key, (file) => transcribe(asset, file, run, rulebook));
}

async function transcribe(asset: AssetRow, file: string, run: PipelineRunRow, rulebook: Rulebook): Promise<Outcome> {
  const speech = ai.for("speech_to_text");
  const measured = await durationMs(file);
  if (measured) await db().updateTable("assets").set({ duration_ms: measured }).where("id", "=", asset.id).execute();

  const pieces: { offset_ms: number; result: Transcription }[] = [];
  await withSpeechChunks(file, param(rulebook, "speech_chunk_seconds", CHUNK_SECONDS), async (chunks) => {
    for (const chunk of chunks) pieces.push({ offset_ms: chunk.offset_ms, result: await speech.transcribe(chunk.path, { contentType: "audio/mpeg" }) });
  });

  const { text, segments, uncertain } = assemble(pieces, rulebook);
  if (!text) throw new AiError("No speech was found in this recording");

  await appendTranscript({ asset, source: "machine", text, segments, uncertain, language: pieces[0]?.result.language ?? null, pipelineRunId: run.id });
  const results = pieces.map((piece) => piece.result);
  return {
    output: { text, segments, uncertain, chunks: pieces.map((piece) => ({ offset_ms: piece.offset_ms, response: piece.result.raw })) },
    provider: results[0]!.provider,
    model: results[0]!.model,
    usage: { audio_seconds: Math.round(results.reduce((sum, result) => sum + (result.usage.audio_seconds ?? 0), 0) * 100) / 100 },
    cost_usd: totalCost(results.map((result) => result.cost_usd)),
  };
}

async function normalizeImage(asset: AssetRow, run: PipelineRunRow, rulebook: Rulebook): Promise<Outcome> {
  const vision = ai.for("vision");
  const original = await findFile(asset.id, "original");
  if (!original) throw new MissingFile(`asset-${asset.id}`);

  const reading = await storage().withLocalFile(original.key, (file) =>
    withModelImage(file, (jpeg) => vision.readHandwriting(jpeg, { instructions: rulebook.instructions, contentType: "image/jpeg" })),
  );
  const text = clean(reading.text);
  if (!text) throw new AiError("No handwriting or text was found on this page");

  const uncertain = locateUncertain(text, reading.uncertain);
  await appendTranscript({ asset, source: "machine", text, uncertain, pipelineRunId: run.id });
  return {
    output: { text, uncertain, reported_uncertain: reading.uncertain },
    provider: reading.provider,
    model: reading.model,
    usage: reading.usage,
    cost_usd: reading.cost_usd,
  };
}

/**
 * Joins the chunk transcripts into one text. Timing is kept every few words
 * (from the model's word times), so a moment that starts mid-sentence still
 * knows where it starts in the recording. Segments the model was unsure about
 * are flagged whole.
 */
export function assemble(pieces: { offset_ms: number; result: Pick<Transcription, "segments"> }[], rulebook: Rulebook): { text: string; segments: TimingSpan[]; uncertain: UncertainSpan[] } {
  const minConfidence = param(rulebook, "speech_min_confidence", 0.5);
  const maxNoSpeech = param(rulebook, "speech_max_no_speech", 0.6);
  const timingWords = param(rulebook, "timing_words", 8);
  let text = "";
  const spans: TimingSpan[] = [];
  const uncertain: UncertainSpan[] = [];

  for (const { offset_ms, result } of pieces) {
    for (const segment of result.segments) {
      const words = clean(segment.text);
      if (!words) continue;

      if (text) text += " ";
      const startChar = text.length;
      text += words;
      for (const span of timedSpans(words, segment, timingWords)) {
        span.start_char += startChar;
        span.end_char += startChar;
        if (span.start_ms !== undefined && span.end_ms !== undefined) {
          span.start_ms += offset_ms;
          span.end_ms += offset_ms;
        }
        if (segment.confidence !== undefined) span.confidence = segment.confidence;
        spans.push(span);
      }

      const low = segment.confidence !== undefined && segment.confidence < minConfidence;
      const silent = segment.no_speech_prob !== undefined && segment.no_speech_prob > maxNoSpeech;
      if (!low && !silent) continue;

      const flagged: UncertainSpan = { start_char: startChar, end_char: text.length, text: words, reason: silent ? "may not be speech" : "hard to hear" };
      if (segment.confidence !== undefined) flagged.confidence = segment.confidence;
      uncertain.push(flagged);
    }
  }
  return { text, segments: spans, uncertain };
}

/**
 * One span per few words when word times are known, otherwise one span for the
 * whole segment. The model's word list has no punctuation and can differ
 * slightly from the text, so words are matched by position.
 */
function timedSpans(text: string, segment: SpeechSegment, timingWords: number): TimingSpan[] {
  const whole: TimingSpan = { start_char: 0, end_char: text.length };
  if (segment.start_ms !== undefined && segment.end_ms !== undefined) {
    whole.start_ms = segment.start_ms;
    whole.end_ms = segment.end_ms;
  }
  const words = tokens(text);
  const times = segment.words ?? [];
  if (times.length === 0 || words.length <= timingWords) return [whole];

  const timeFor = (index: number) => times[words.length === times.length ? index : Math.floor((index * times.length) / words.length)]!;
  const spans: TimingSpan[] = [];
  for (let first = 0; first < words.length; first += timingWords) {
    const group = words.slice(first, first + timingWords);
    spans.push({
      start_char: group[0]!.start,
      end_char: group[group.length - 1]!.stop,
      start_ms: timeFor(first).start_ms,
      end_ms: timeFor(first + group.length - 1).end_ms,
    });
  }
  return spans;
}

/**
 * Finds each flagged reading in the page text, in order, so the same word
 * flagged twice marks two different places.
 */
export function locateUncertain(text: string, reported: { text: string; reason: string }[]): UncertainSpan[] {
  const cursors = new Map<string, number>();
  const spans: UncertainSpan[] = [];
  for (const item of reported ?? []) {
    const reading = String(item.text ?? "").trim();
    if (!reading) continue;

    const from = cursors.get(reading) ?? 0;
    let index = text.indexOf(reading, from);
    if (index < 0) index = text.toLowerCase().indexOf(reading.toLowerCase(), from);
    if (index < 0) continue;

    cursors.set(reading, index + reading.length);
    spans.push({ start_char: index, end_char: index + reading.length, text: text.slice(index, index + reading.length), reason: String(item.reason ?? "").trim() || "hard to read" });
  }
  return spans.sort((a, b) => a.start_char - b.start_char);
}

export function clean(text: string): string {
  return String(text ?? "")
    .normalize("NFC")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
