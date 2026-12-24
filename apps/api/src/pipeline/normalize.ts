import { stat } from "node:fs/promises";
import { AiError, TransientError, ai, type Transcription } from "../ai";
import { db } from "../db";
import type { AssetRow, PipelineRunRow, Rulebook, UncertainSpan } from "../db/schema";
import { attachDerivedFile, findFile } from "../domain/files";
import { param } from "../domain/rulebooks";
import { appendTranscript } from "../domain/transcripts";
import { CHUNK_SECONDS, MediaError, durationMs, withAudioTrack, withModelImage, withSpeechChunks } from "../media";
import { storage } from "../storage";
import { MissingFile } from "../storage/local";
import { recordRun, totalCost, type Outcome, type PassContext } from "./pass";
import { assembleSpeech, clean } from "./speech-text";
import { WHOLE_FILE_PART, assetLedger } from "../domain/vendor-transcripts";
import { BudgetReached } from "./budget";

export { assemble, assembleWords, clean } from "./speech-text";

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
          return normalizeImage(asset, row, rulebook, context.signal);
        default:
          return normalizeRecording(asset, row, rulebook, context.signal);
      }
    });
    await setAssetStatus(asset, "transcribed");
    return run;
  } catch (error) {
    if (error instanceof TransientError) await setAssetStatus(asset, "stored");
    // Paused, not broken: the input says why, and a retry reads it once the budget allows.
    else if (error instanceof BudgetReached) await setAssetStatus(asset, "failed", error.message);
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
async function normalizeRecording(asset: AssetRow, run: PipelineRunRow, rulebook: Rulebook, signal: AbortSignal | undefined): Promise<Outcome> {
  let track = await findFile(asset.id, "audio_track");
  if (!track) {
    const original = await findFile(asset.id, "original");
    if (!original) throw new MissingFile(`asset-${asset.id}`);
    track = await storage().withLocalFile(original.key, (source) =>
      withAudioTrack(source, async (audio) => attachDerivedFile(asset.id, "audio_track", audio, `audio-${asset.id}.m4a`, "audio/mp4", (await stat(audio)).size), signal),
    );
  }
  const contentType = track.content_type || "audio/mp4";
  return storage().withLocalFile(track.key, (file) => transcribe(asset, file, contentType, run, rulebook, signal));
}

// Under v2 a service that takes whole files gets the seekable copy in one
// request; any other (whisper-1), and every service under v1, gets chunks.
async function transcribe(asset: AssetRow, file: string, contentType: string, run: PipelineRunRow, rulebook: Rulebook, signal: AbortSignal | undefined): Promise<Outcome> {
  // What the service leaves at the vendor is recorded against this input, so a retry resumes it and nothing is left behind.
  const ledger = assetLedger(asset.id, WHOLE_FILE_PART);
  let part = 0;
  const speech = ai.for("speech_to_text");
  const measured = await durationMs(file);
  if (measured) await db().updateTable("assets").set({ duration_ms: measured }).where("id", "=", asset.id).execute();

  const wholeFileRule = param<boolean | null>(rulebook, "speech_whole_file", null);
  const whole = wholeFileRule === true && speech.wholeFiles === true;
  const pieces: { offset_ms: number; result: Transcription }[] = [];
  if (whole) {
    pieces.push({ offset_ms: 0, result: await speech.transcribe(file, { contentType, signal, ledger }) });
  } else {
    await withSpeechChunks(file, param(rulebook, "speech_chunk_seconds", CHUNK_SECONDS), async (chunks) => {
      for (const chunk of chunks) {
        if (signal?.aborted) throw new TransientError("Transcription stopped: the job was stopped");
        // Each chunk has its own record, so a retry resumes each chunk's own transcript.
        pieces.push({ offset_ms: chunk.offset_ms, result: await speech.transcribe(chunk.path, { contentType: "audio/mpeg", signal, ledger: assetLedger(asset.id, part++) }) });
      }
    }, signal);
  }

  const { text, segments, uncertain } = assembleSpeech(pieces, rulebook);
  if (!text) throw new AiError("No speech was found in this recording");

  await appendTranscript({ asset, source: "machine", text, segments, uncertain, language: pieces[0]?.result.language ?? null, pipelineRunId: run.id });
  const results = pieces.map((piece) => piece.result);
  const output: Record<string, unknown> = { text, segments, uncertain, chunks: pieces.map((piece) => ({ offset_ms: piece.offset_ms, response: piece.result.raw })) };
  if (wholeFileRule !== null) {
    output.whole_file = whole;
    output.language = pieces[0]?.result.language ?? null;
  }
  return {
    output,
    provider: results[0]!.provider,
    model: results[0]!.model,
    usage: { audio_seconds: Math.round(results.reduce((sum, result) => sum + (result.usage.audio_seconds ?? 0), 0) * 100) / 100 },
    cost_usd: totalCost(results.map((result) => result.cost_usd)),
  };
}

async function normalizeImage(asset: AssetRow, run: PipelineRunRow, rulebook: Rulebook, signal: AbortSignal | undefined): Promise<Outcome> {
  const vision = ai.for("vision");
  const original = await findFile(asset.id, "original");
  if (!original) throw new MissingFile(`asset-${asset.id}`);

  const reading = await storage().withLocalFile(original.key, (file) =>
    withModelImage(file, (jpeg) => vision.readHandwriting(jpeg, { instructions: rulebook.instructions, contentType: "image/jpeg" }), signal),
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

