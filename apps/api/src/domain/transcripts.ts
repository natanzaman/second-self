import type { TranscriptSource } from "@second-self/shared";
import { db, json, type Db } from "../db";
import type { AssetRow, TimingSpan, TranscriptRow, UncertainSpan } from "../db/schema";
import { invalid } from "../errors";
import { remapSegments } from "./text-alignment";

// The text of one input. Versions only ever accumulate: the machine original is
// kept, and each correction is a new version that becomes current.

export interface NewTranscript {
  asset: Pick<AssetRow, "id" | "entry_id">;
  source: TranscriptSource;
  text: string;
  segments?: TimingSpan[];
  uncertain?: UncertainSpan[];
  language?: string | null;
  pipelineRunId?: number | null;
  /** True when there is nothing for you to check (typed text, or your own correction). */
  reviewed?: boolean;
}

/**
 * Adds a version for this asset and makes it the current one, unless you have
 * corrected the text: a machine reading that finishes after your correction is
 * kept as a version, and your correction stays current.
 */
export async function appendTranscript(input: NewTranscript, conn: Db = db()): Promise<TranscriptRow> {
  const work = async (tx: Db) => {
    // Serialise per asset so two writers cannot both claim the next version.
    await tx.selectFrom("assets").select("id").where("id", "=", input.asset.id).forUpdate().executeTakeFirstOrThrow();
    const last = await tx.selectFrom("transcripts").select((eb) => eb.fn.max("version").as("version")).where("asset_id", "=", input.asset.id).executeTakeFirst();
    const current = input.source === "user" || (await currentTranscript(input.asset.id, tx))?.source !== "user";
    if (current) await tx.updateTable("transcripts").set({ current: false }).where("asset_id", "=", input.asset.id).where("current", "=", true).execute();
    return tx
      .insertInto("transcripts")
      .values({
        entry_id: input.asset.entry_id,
        asset_id: input.asset.id,
        version: (last?.version ?? 0) + 1,
        source: input.source,
        text: input.text,
        segments: json(input.segments ?? []),
        uncertain: json(input.uncertain ?? []),
        language: input.language ?? null,
        pipeline_run_id: input.pipelineRunId ?? null,
        uncertain_reviewed_at: input.reviewed ? new Date() : null,
        current,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  };
  return conn.isTransaction ? work(conn) : conn.transaction().execute(work);
}

export async function currentTranscript(assetId: number, conn: Db = db()): Promise<TranscriptRow | null> {
  return (await conn.selectFrom("transcripts").selectAll().where("asset_id", "=", assetId).where("current", "=", true).executeTakeFirst()) ?? null;
}

/**
 * Your correction. Saving means you have looked at the flagged words, so the new
 * version carries none. Recording timestamps are carried across the edit.
 */
export async function correctTranscript(transcript: TranscriptRow, newText: string, conn: Db = db()): Promise<TranscriptRow> {
  const text = String(newText ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) throw invalid("A transcript cannot be empty");
  if (text === transcript.text) return transcript;

  return appendTranscript(
    {
      asset: { id: transcript.asset_id, entry_id: transcript.entry_id },
      source: "user",
      text,
      segments: remapSegments(transcript.text, text, transcript.segments),
      language: transcript.language,
      reviewed: true,
    },
    conn,
  );
}

export function uncertainPending(transcript: Pick<TranscriptRow, "uncertain" | "uncertain_reviewed_at">): boolean {
  return transcript.uncertain.length > 0 && transcript.uncertain_reviewed_at === null;
}

/** The flagged words are right as they stand. The flags stay on record. */
export async function confirmUncertain(transcript: TranscriptRow, conn: Db = db()): Promise<void> {
  if (!uncertainPending(transcript)) return;
  await conn.updateTable("transcripts").set({ uncertain_reviewed_at: new Date() }).where("id", "=", transcript.id).execute();
}

/** The recording time for a character range, from the surrounding segments. */
export function timeRangeFor(transcript: Pick<TranscriptRow, "segments">, startChar: number, endChar: number): [number | null, number | null] {
  const covering = transcript.segments.filter(
    (segment) => segment.start_ms !== undefined && segment.start_ms !== null && segment.end_char > startChar && segment.start_char < endChar,
  );
  if (covering.length === 0) return [null, null];
  return [covering[0]!.start_ms ?? null, covering[covering.length - 1]!.end_ms ?? null];
}
