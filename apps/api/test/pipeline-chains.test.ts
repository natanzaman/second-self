import { describe, expect, test } from "vitest";
import { ai, type Transcription } from "../src/ai";
import { db } from "../src/db";
import { correctTranscript } from "../src/domain/transcripts";
import { enqueueProcessing } from "../src/pipeline";
import { RoutedLlm, item } from "./support/fake-extraction";
import { activeMoments, currentTranscriptOf, firstAsset, mediaEntry, process, reload, runsOf, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { GatedLlm, until, wait } from "./support/gated";
import { queue } from "./support/setup";

// Only one chain of jobs works on an entry at a time, and the newest wins.
// The real queue runs several jobs at once; two drains side by side do the same here.

/** Runs the queue the way two workers would: two jobs at a time. */
async function drainTwoAtOnce(): Promise<void> {
  await Promise.all([queue.drain(), queue.drain()]);
}

/** A speech service that takes a while to answer, as a real one does. */
class SlowSpeech {
  readonly provider = "fake";
  readonly model = "fake-slow-speech";
  calls = 0;
  /** The most requests in flight at once. */
  mostAtOnce = 0;
  private inFlight = 0;

  async transcribe(): Promise<Transcription> {
    this.calls += 1;
    this.inFlight += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.inFlight);
    await wait(150);
    this.inFlight -= 1;
    return {
      text: "I walked to the harbour.",
      segments: [{ text: "I walked to the harbour.", start_ms: 0, end_ms: 1500, confidence: 0.9 }],
      language: "en",
      duration_ms: 1500,
      provider: this.provider,
      model: this.model,
      usage: { audio_seconds: 1.5 },
      cost_usd: 0.0004,
      raw: { ok: true },
    };
  }
}

describe("one chain at a time per entry", () => {
  test("two chains started together transcribe a recording once", async () => {
    const speech = new SlowSpeech();
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");

    await ai.with({ speech_to_text: speech }, async () => {
      await enqueueProcessing(entry.id, { trigger: "upload" });
      await enqueueProcessing(entry.id, { trigger: "upload" });
      await drainTwoAtOnce();
    });

    expect(speech.calls).toBe(1);
    const transcripts = await db().selectFrom("transcripts").select("id").where("entry_id", "=", entry.id).execute();
    expect(transcripts).toHaveLength(1);
    expect(await runsOf(entry, "normalize")).toHaveLength(1);
    expect(await runsOf(entry, "segment")).toHaveLength(1);
    expect((await reload(entry)).status).toBe("ready");
  });

  test("two chains started together read the entry's plans once", async () => {
    const llm = new RoutedLlm({
      extraction: () => ({ extractions: [{ moment: 1, mentions: [], items: [item("intention", "email the landlord", "email the landlord")] }] }),
    });
    const entry = await textEntry("I should email the landlord about the heating.", new Date().toISOString().slice(0, 10));

    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id, { trigger: "upload" });
      await enqueueProcessing(entry.id, { trigger: "upload" });
      await drainTwoAtOnce();
    });

    expect(llm.count("extraction")).toBe(1);
    expect(await db().selectFrom("transcripts").select("id").where("entry_id", "=", entry.id).execute()).toHaveLength(1);
    const items = await db().selectFrom("extracted_items").select("id").where("entry_id", "=", entry.id).where("active", "=", true).execute();
    expect(items).toHaveLength(1);
    const suggestions = await db().selectFrom("suggestions").select("id").where("entry_id", "=", entry.id).execute();
    expect(suggestions).toHaveLength(1);
  });

  test("an older chain stops at its next step once a newer one is asked for", async () => {
    const llm = new RoutedLlm();
    const entry = await textEntry("A quiet day at home.");
    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id, { trigger: "upload", force: ["extract"] });
      await enqueueProcessing(entry.id, { trigger: "rerun", force: ["extract"] });
      await queue.drain();
    });

    // One chain did the work: one of each pass, not two.
    expect(await runsOf(entry, "normalize")).toHaveLength(1);
    expect(await runsOf(entry, "segment")).toHaveLength(1);
    expect(llm.count("extraction")).toBe(1);
    expect(await runsOf(entry, "extract")).toHaveLength(1);
    expect((await reload(entry)).status).toBe("ready");
  });

  test("work an older chain still owed is carried into the newer one", async () => {
    const llm = new RoutedLlm();
    const entry = await textEntry("A quiet day at home.");
    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id, { trigger: "upload" });
      await queue.drain();
      expect(llm.count("extraction")).toBe(1);

      // The date changed (extract and propose forced), then a plain retry came before that chain ran.
      await enqueueProcessing(entry.id, { trigger: "correction", force: ["extract", "propose"] });
      await enqueueProcessing(entry.id, { trigger: "upload" });
      await queue.drain();
    });

    // The retry did not drop the re-reading the date change asked for, and it was done once.
    expect(llm.count("extraction")).toBe(2);
  });

  test("a correction made while an older chain is reading the entry: the newer chain sees the new text and nothing stale stays live", async () => {
    const llm = new GatedLlm({
      extraction: (input) =>
        input.includes("landlord")
          ? { extractions: [{ moment: 1, mentions: [], items: [item("intention", "email the landlord", "email the landlord")] }] }
          : { extractions: [{ moment: 1, mentions: [], items: [item("intention", "call the plumber", "call the plumber")] }] },
    });
    const entry = await textEntry("I should email the landlord about the heating.", new Date().toISOString().slice(0, 10));

    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id, { trigger: "upload" });
      const first = queue.drain();
      expect(await until(() => llm.waiting === 1)).toBe(true); // the old chain is mid-way through reading the plans

      const transcript = await currentTranscriptOf(await firstAsset(entry));
      await correctTranscript(transcript, "I should call the plumber about the heating.");
      await enqueueProcessing(entry.id, { trigger: "correction" });
      const second = queue.drain();

      // Give a second reader the chance to start beside the first (it must not), then let the model answer.
      await until(() => llm.waiting === 2, 300);
      expect(llm.waiting).toBe(1);
      llm.release();
      await Promise.all([first, second]);
    });

    const moments = await activeMoments(entry);
    expect(moments.map((moment) => moment.text)).toEqual(["I should call the plumber about the heating."]);
    const live = await db().selectFrom("extracted_items").select(["text", "moment_id"]).where("entry_id", "=", entry.id).where("active", "=", true).execute();
    expect(live.map((row) => row.text)).toEqual(["call the plumber"]);
    expect(live.every((row) => moments.some((moment) => moment.id === row.moment_id))).toBe(true);
    const waiting = await db().selectFrom("suggestions").select(["title", "status"]).where("entry_id", "=", entry.id).where("status", "=", "pending").execute();
    expect(waiting.map((row) => row.title)).toEqual([expect.stringMatching(/plumber/i)]);
    expect((await reload(entry)).status).toBe("ready");
  });

  test("the same job delivered twice at once: the lock keeps the two copies from working side by side", async () => {
    const speech = new SlowSpeech();
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: speech }, async () => {
      await process(entry);
      await enqueueProcessing(entry.id, { trigger: "rerun", force: ["normalize"] });
      queue.ready.push(structuredClone(queue.ready[0]!));
      await drainTwoAtOnce();
    });
    expect(speech.mostAtOnce).toBe(1);
    expect(speech.calls).toBe(2); // the first reading and the forced one, never the copy
    expect((await reload(entry)).status).toBe("ready");
  });

  test("a job delivered again after it finished does not repeat its paid work or split the chain", async () => {
    const speech = new SlowSpeech();
    const llm = new RoutedLlm();
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: speech, llm }, async () => {
      await process(entry);
      expect([speech.calls, llm.count("extraction")]).toEqual([1, 1]);

      // A forced re-reading whose first job the queue hands out again once it has run (a redelivery after a crash).
      await enqueueProcessing(entry.id, { trigger: "rerun", force: ["normalize", "extract"] });
      const copy = structuredClone(queue.ready[0]!);
      await queue.drainOne();
      queue.ready.push(copy);
      await queue.drain();
    });

    expect(speech.calls).toBe(2);
    expect(llm.count("extraction")).toBe(2);
    expect(queue.ran.filter((name) => name === "pipeline.propose")).toHaveLength(2); // one per chain
    expect((await reload(entry)).status).toBe("ready");
  });

  test("a later job delivered again after the chain moved on stops quietly", async () => {
    const llm = new RoutedLlm();
    const entry = await textEntry("A quiet day at home.");
    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id, { trigger: "rerun", force: ["extract"] });
      // Run up to extract, keep a copy of that job, and let the chain finish.
      while (queue.ready[0] && !queue.ran.includes("pipeline.resolve")) {
        const next = queue.ready[0];
        if (next.name === "pipeline.extract") queue.ready.push(structuredClone(next));
        await queue.drainOne();
      }
      await queue.drain();
    });
    expect(llm.count("extraction")).toBe(1);
    expect(await runsOf(entry, "extract")).toHaveLength(1);
  });

  test("a pass forced and finished is not forced again by a plain retry after a later failure", async () => {
    const entry = await process(
      await textEntry(
        "Went sailing with Dana this morning. The wind was strong and I loved it. I really want to learn to sail properly. " +
          "After lunch I worked on the journal app. I should email the landlord about the heating tomorrow. It keeps cutting out at night.",
      ),
    );
    const transcripts = async () => (await db().selectFrom("transcripts").select("id").where("entry_id", "=", entry.id).execute()).length;
    const before = await transcripts();

    // Read again from scratch; normalize finishes, then segment breaks.
    const broken = { provider: "fake", model: "broken", json: async () => { throw new Error("a bug"); } };
    await ai.with({ llm: broken as never }, async () => {
      await enqueueProcessing(entry.id, { trigger: "rerun", force: ["normalize", "segment"] });
      await queue.drain();
    });
    expect(await transcripts()).toBe(before + 1);
    const failed = await reload(entry);
    expect(failed.status).toBe("failed");

    await enqueueProcessing(entry.id, { trigger: "upload" });
    await queue.drain();
    expect(await transcripts()).toBe(before + 1); // not read a third time
    expect((await reload(entry)).status).toBe("ready");
  });
});
