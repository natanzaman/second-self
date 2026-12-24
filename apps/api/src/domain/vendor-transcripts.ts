import { DEFAULT_SPEECH_MODELS } from "../ai";
import { AssemblyAiProvider, assemblyAiKey } from "../ai/providers/assemblyai";
import type { TranscriptLedger } from "../ai/types";
import { db } from "../db";

// The record of transcripts a speech service still holds for the app
// (vendor_transcripts, migration 006). The normalize pass writes to it through
// a ledger for one input; the clean-up job deletes what is left.

export const VENDOR_CLEANUP_JOB = "speech.cleanup";
export const VENDOR_CLEANUP_CRON = "*/15 * * * *";

/**
 * A pending transcript older than this belongs to no job any more (a normalize
 * attempt may run 3 hours and is retried 5 times with delays of minutes), so
 * the clean-up job deletes it.
 */
export const STALE_PENDING_MS = 24 * 60 * 60 * 1000;

/**
 * The part a recording sent whole is recorded under. Chunks count from 0, so a
 * retry that cuts the recording up never takes the whole transcript for its
 * first chunk's, or the other way round. (Until 2026-12-24 a whole one was 0 too.)
 */
export const WHOLE_FILE_PART = -1;

/** The ledger for one input (and, for a recording sent in chunks, one chunk of it). */
export function assetLedger(assetId: number | null, part = 0): TranscriptLedger {
  return {
    async pending(provider) {
      if (assetId === null) return null;
      const row = await db()
        .selectFrom("vendor_transcripts")
        .select("external_id")
        .where("asset_id", "=", assetId)
        .where("provider", "=", provider)
        .where("part", "=", part)
        .where("state", "=", "pending")
        .orderBy("id", "desc")
        .executeTakeFirst();
      return row?.external_id ?? null;
    },
    async submitted(provider, id) {
      await db()
        .insertInto("vendor_transcripts")
        .values({ provider, external_id: id, asset_id: assetId, part, state: "pending" })
        .onConflict((conflict) => conflict.columns(["provider", "external_id"]).doUpdateSet({ state: "pending", updated_at: new Date() }))
        .execute();
    },
    async deleted(provider, id) {
      await db().deleteFrom("vendor_transcripts").where("provider", "=", provider).where("external_id", "=", id).execute();
    },
    async undeleted(provider, id, status) {
      await db()
        .insertInto("vendor_transcripts")
        .values({ provider, external_id: id, asset_id: assetId, part, state: "delete", attempts: 1, last_status: status })
        .onConflict((conflict) =>
          conflict.columns(["provider", "external_id"]).doUpdateSet((eb) => ({
            state: "delete",
            attempts: eb("vendor_transcripts.attempts", "+", 1),
            last_status: status,
            updated_at: new Date(),
          })),
        )
        .execute();
    },
  };
}

/**
 * Deletes, at the vendor, every transcript whose delete failed, and every
 * pending one no job came back for. A row goes once the vendor confirms; one
 * that fails again stays, with its attempts and status, for the next run.
 * Without the vendor's key nothing is tried and every row stays.
 */
export async function sweepVendorTranscripts(now = new Date()): Promise<{ deleted: number; kept: number }> {
  const rows = await db()
    .selectFrom("vendor_transcripts")
    .selectAll()
    .where((eb) => eb.or([eb("state", "=", "delete"), eb.and([eb("state", "=", "pending"), eb("created_at", "<", new Date(now.getTime() - STALE_PENDING_MS))])]))
    .orderBy("id")
    .execute();

  let assemblyai: AssemblyAiProvider | null = null;
  if (assemblyAiKey()) {
    try {
      assemblyai = new AssemblyAiProvider(DEFAULT_SPEECH_MODELS.assemblyai);
    } catch {
      assemblyai = null;
    }
  }

  let deleted = 0;
  let kept = 0;
  for (const row of rows) {
    if (row.provider !== "assemblyai" || !assemblyai) {
      kept += 1;
      continue;
    }
    const outcome = await assemblyai.deleteTranscript(row.external_id);
    if (outcome.deleted) {
      await db().deleteFrom("vendor_transcripts").where("id", "=", row.id).execute();
      deleted += 1;
    } else {
      console.warn(`AssemblyAI transcript ${row.external_id} was not deleted (${outcome.status})`);
      await db()
        .updateTable("vendor_transcripts")
        .set((eb) => ({ state: "delete", attempts: eb("attempts", "+", 1), last_status: outcome.status, updated_at: new Date() }))
        .where("id", "=", row.id)
        .execute();
      kept += 1;
    }
  }
  return { deleted, kept };
}
