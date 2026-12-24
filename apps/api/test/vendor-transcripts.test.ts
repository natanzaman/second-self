import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TransientError, ai } from "../src/ai";
import { AssemblyAiProvider } from "../src/ai/providers/assemblyai";
import { db } from "../src/db";
import { currentText } from "../src/domain/entries";
import { STALE_PENDING_MS, VENDOR_CLEANUP_CRON, VENDOR_CLEANUP_JOB, assetLedger, sweepVendorTranscripts } from "../src/domain/vendor-transcripts";
import { firstAsset, mediaEntry, process as runEntry, reload } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { queue } from "./support/setup";

// What the app leaves at AssemblyAI is recorded in vendor_transcripts the
// moment it exists, so a retry resumes it rather than uploading again, and a
// clean-up job deletes whatever a job could not.

let server: Server;
let requests: string[];
let status = "processing";
let deleteStatus = 200;
const saved = { ...process.env };

const WORDS = ["I", "walked", "home."].map((text, index) => ({ text, start: index * 400, end: index * 400 + 300, confidence: 0.95 }));

beforeEach(async () => {
  requests = [];
  status = "processing";
  deleteStatus = 200;
  server = createServer((incoming, outgoing) => {
    incoming.resume();
    incoming.on("end", () => {
      const route = `${incoming.method} ${incoming.url}`;
      requests.push(route);
      const reply = (code: number, body: unknown) => outgoing.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (route === "POST /v2/upload") return reply(200, { upload_url: "https://cdn.assemblyai.com/upload/never-stored" });
      if (route === "POST /v2/transcript") return reply(200, { id: "tr_1", status: "queued" });
      if (route === "GET /v2/transcript/tr_1") {
        return reply(200, status === "completed" ? { id: "tr_1", status, text: "I walked home.", words: WORDS, language_code: "en", audio_duration: 2 } : { id: "tr_1", status });
      }
      if (route === "GET /v2/transcript/tr_1/paragraphs") return reply(200, { paragraphs: [{ start: 0, end: 1100, words: WORDS }] });
      if (incoming.method === "DELETE") return reply(deleteStatus, {});
      return reply(404, { error: "Not found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.SECOND_SELF_ASSEMBLYAI_API_KEY = "aai-test-key";
  process.env.SECOND_SELF_ASSEMBLYAI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  process.env = { ...saved };
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

const rows = () => db().selectFrom("vendor_transcripts").selectAll().orderBy("id").execute();
const provider = () => new AssemblyAiProvider("assemblyai-stt-3-7", { pollMs: 1, maxPollMs: 5, maxWaitMs: 150 });

describe("AssemblyAI transcripts on record", () => {
  test("the record holds the provider, the id, the input, the time, attempts and status, and never the upload link", async () => {
    const columns = await db()
      .selectFrom("information_schema.columns" as never)
      .select("column_name" as never)
      .where("table_name" as never, "=", "vendor_transcripts" as never)
      .execute();
    expect((columns as unknown as { column_name: string }[]).map((column) => column.column_name).sort()).toEqual([
      "asset_id", "attempts", "created_at", "external_id", "id", "last_status", "part", "provider", "state", "updated_at",
    ]);
  });

  test("a job that runs out of time leaves its transcript on record; the retry resumes it, uploads nothing, and deletes it", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    const asset = await firstAsset(entry);
    const speech = provider();

    await ai.with({ speech_to_text: speech }, async () => {
      await expect(runEntry(entry)).rejects.toThrow(TransientError);
      expect(await rows()).toMatchObject([{ provider: "assemblyai", external_id: "tr_1", asset_id: asset.id, state: "pending" }]);
      // Kept apart from the first chunk of the same recording: neither is resumed as the other.
      expect(await assetLedger(asset.id, 0).pending("assemblyai")).toBeNull();
      expect(requests.filter((route) => route.startsWith("DELETE"))).toEqual([]);
      expect(JSON.stringify(await rows())).not.toContain("never-stored");

      status = "completed";
      requests = [];
      await queue.drain({ retry: true });
    });

    expect(requests).toEqual(["GET /v2/transcript/tr_1", "GET /v2/transcript/tr_1/paragraphs", "DELETE /v2/transcript/tr_1"]);
    expect(await currentText(entry.id)).toBe("I walked home.");
    expect((await reload(entry)).status).toBe("ready");
    expect(await rows()).toEqual([]);
  });

  test("a delete that fails is kept for the clean-up job, which retries it until AssemblyAI confirms", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    status = "completed";
    deleteStatus = 500;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await ai.with({ speech_to_text: provider() }, () => runEntry(entry));
    expect((await reload(entry)).status).toBe("ready"); // the entry does not suffer for it
    expect(await rows()).toMatchObject([{ external_id: "tr_1", state: "delete", attempts: 1, last_status: "500" }]);
    expect(warn.mock.calls.map((call) => call.join(" "))).toEqual(["AssemblyAI transcript tr_1 was not deleted (500)"]);

    expect(await sweepVendorTranscripts()).toEqual({ deleted: 0, kept: 1 });
    expect(await rows()).toMatchObject([{ state: "delete", attempts: 2, last_status: "500" }]);

    deleteStatus = 200;
    expect(await sweepVendorTranscripts()).toEqual({ deleted: 1, kept: 0 });
    expect(await rows()).toEqual([]);
  });

  test("the clean-up job deletes pending transcripts no job came back for, and leaves recent ones to their job", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    const ledger = assetLedger((await firstAsset(entry)).id);
    await ledger.submitted("assemblyai", "tr_old");
    await ledger.submitted("assemblyai", "tr_new");
    await db().updateTable("vendor_transcripts").set({ created_at: new Date(Date.now() - STALE_PENDING_MS - 60_000) }).where("external_id", "=", "tr_old").execute();

    expect(await sweepVendorTranscripts()).toEqual({ deleted: 1, kept: 0 });
    expect(requests).toEqual(["DELETE /v2/transcript/tr_old"]);
    expect((await rows()).map((row) => [row.external_id, row.state])).toEqual([["tr_new", "pending"]]);
    expect(await ledger.pending("assemblyai")).toBe("tr_new");
  });

  test("without an AssemblyAI key the clean-up job leaves every record for later", async () => {
    const ledger = assetLedger(null);
    await ledger.undeleted("assemblyai", "tr_1", "500");
    delete process.env.SECOND_SELF_ASSEMBLYAI_API_KEY;
    expect(await sweepVendorTranscripts()).toEqual({ deleted: 0, kept: 1 });
    expect(requests).toEqual([]);
  });

  test("the clean-up job runs every fifteen minutes", () => {
    expect([VENDOR_CLEANUP_JOB, VENDOR_CLEANUP_CRON]).toEqual(["speech.cleanup", "*/15 * * * *"]);
  });
});
