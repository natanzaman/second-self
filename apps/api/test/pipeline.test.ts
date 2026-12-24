import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TransientError, ai } from "../src/ai";
import { db, json } from "../src/db";
import { currentText } from "../src/domain/entries";
import { findFile } from "../src/domain/files";
import { currentRulebook } from "../src/domain/rulebooks";
import { correctTranscript } from "../src/domain/transcripts";
import { QUEUES, enqueueProcessing } from "../src/pipeline";
import { RETRY_LIMIT } from "../src/pipeline/queue";
import { storage } from "../src/storage";
import { FakeEmbedding, FakeLlm, FakeSpeech, FakeVision, Unavailable } from "./support/fake-ai";
import { RoutedLlm } from "./support/fake-extraction";
import { activeMoments, addAsset, assetsOf, count, currentTranscriptOf, firstAsset, mediaEntry, process, reload, runsOf, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { queue } from "./support/setup";

const LONG =
  "Went sailing with Dana this morning. The wind was strong and I loved it. I really want to learn to sail " +
  "properly.\n\nAfter lunch I worked on the journal app. I should email the landlord about the heating " +
  "tomorrow. It keeps cutting out at night and I am tired of it. Mornings are clearly my best working hours.";

async function withRule<T>(pass: string, params: Record<string, unknown>, work: () => Promise<T>): Promise<T> {
  const rulebook = await currentRulebook(pass);
  await db().updateTable("rulebooks").set({ params: json({ ...rulebook.params, ...params }) }).where("id", "=", rulebook.id).execute();
  return work();
}

describe("the pipeline", () => {
  test("a typed entry is normalised, segmented by rules and marked ready with no models configured", async () => {
    const entry = await process(await textEntry(LONG));

    expect(entry.status).toBe("ready");
    const transcript = await currentTranscriptOf(await firstAsset(entry));
    expect(transcript.source).toBe("typed");
    const moments = await activeMoments(entry);
    expect(moments).toHaveLength(2); // one moment per paragraph
    for (const moment of moments) expect(transcript.text.slice(moment.start_char, moment.end_char)).toBe(moment.text);
    expect(moments.reduce((sum, moment) => sum + moment.text.length, 0) + 2).toBe(transcript.text.length); // moments cover the whole text

    const runs = await runsOf(entry);
    // With no models, extraction and embeddings each say once that they were skipped.
    expect(runs.map((run) => run.pass)).toEqual(["normalize", "segment", "extract", "connect"]);
    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded", "skipped", "skipped"]);
    expect(runs[1]!.rule_version).toBe("segment@1");
    expect((runs[1]!.input as { text: string }).text).toBe(LONG); // the full input is saved
    expect((runs[1]!.output as { method: string }).method).toBe("rules");
    expect(entry.preview).toBe(LONG.replace(/\s+/g, " "));
    expect(entry.processed_at).not.toBeNull();
  });

  test("a language model decides the moments and labels them", async () => {
    const llm = new FakeLlm(() => ({
      moments: [
        { first_sentence: 1, last_sentence: 3, label: "sailing with Dana" },
        { first_sentence: 4, last_sentence: 4, label: "working on the app" },
        { first_sentence: 5, last_sentence: 7, label: "heating and the landlord" },
      ],
    }));

    const entry = await ai.with({ llm, embedding: new FakeEmbedding() }, async () => process(await textEntry(LONG)));

    expect(llm.inputs[0]).toMatch(/^1\. Went sailing with Dana this morning\.\n2\. /);
    const moments = await activeMoments(entry);
    expect(moments.map((moment) => moment.label)).toEqual(["sailing with Dana", "working on the app", "heating and the landlord"]);
    expect(moments[1]!.text).toBe("After lunch I worked on the journal app.");
    for (const moment of moments) {
      expect(JSON.parse(moment.embedding!)).toHaveLength(26);
      expect(moment.embedding_model).toBe("fake-embedding");
    }

    const [segment] = await runsOf(entry, "segment");
    expect([(segment!.output as { method: string }).method, segment!.model, Number(segment!.cost_usd)]).toEqual(["model", "fake-llm", 0.002]);
    expect((await runsOf(entry, "connect"))[0]!.status).toBe("succeeded");
  });

  test("splitting a long entry says its instructions will be reused, and a single request does not", async () => {
    const llm = new RoutedLlm({ segment: (input) => ({ moments: [{ first_sentence: 1, last_sentence: input.split("\n").length, label: "all" }] }) });
    const asked = async (window: number) => {
      llm.calls = [];
      await withRule("segment", { window_sentences: window }, () => ai.with({ llm }, async () => process(await textEntry(LONG))));
      return llm.calls.filter((call) => call.name === "segment").map((call) => call.reuse);
    };
    expect(await asked(3)).toEqual([true, true, true]); // 7 sentences: 3 + 3 + 1
    expect(await asked(7)).toEqual([undefined]); // exactly one window
    expect(await asked(160)).toEqual([undefined]);
  });

  test("a model that skips sentences is not trusted: the rules take over and the reason is recorded", async () => {
    const llm = new FakeLlm(() => ({ moments: [{ first_sentence: 1, last_sentence: 2, label: "partial" }] }));
    const entry = await ai.with({ llm }, async () => process(await textEntry(LONG)));

    const output = (await runsOf(entry, "segment"))[0]!.output as { method: string; fallback_reason: string };
    expect(output.method).toBe("rules");
    expect(output.fallback_reason).toMatch("did not cover the whole entry");
    expect(Number((await runsOf(entry, "segment"))[0]!.cost_usd)).toBe(0.002); // the answer was thrown away, not the money
    expect(await activeMoments(entry)).toHaveLength(2);
  });

  test("audio is transcribed with timestamps and unsure segments are flagged", async () => {
    const speech = new FakeSpeech([
      { text: "I called my sister today.", start_ms: 0, end_ms: 1800, confidence: 0.92 },
      { text: "She is moving to Lisbin.", start_ms: 1900, end_ms: 3400, confidence: 0.31 },
      { text: "Different subject now, the garden needs work.", start_ms: 9000, end_ms: 12_000, confidence: 0.9, no_speech_prob: 0.1 },
    ]);
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    const processed = await ai.with({ speech_to_text: speech }, () => process(entry));

    const asset = await firstAsset(entry);
    const transcript = await currentTranscriptOf(asset);
    expect(processed.status).toBe("ready");
    expect(asset.status).toBe("transcribed");
    expect(Math.abs(asset.duration_ms! - 2000)).toBeLessThanOrEqual(200);
    expect(transcript.text).toBe("I called my sister today. She is moving to Lisbin. Different subject now, the garden needs work.");
    expect(transcript.uncertain).toEqual([{ start_char: 26, end_char: 50, confidence: 0.31, text: "She is moving to Lisbin.", reason: "hard to hear" }]);

    const [run] = await runsOf(entry, "normalize");
    expect([run!.model, (run!.input as { content_type: string }).content_type]).toEqual(["fake-speech", "audio/mp4"]);
    expect((run!.output as { chunks: unknown[] }).chunks).toHaveLength(1);
    const original = (await findFile(asset.id, "original"))!;
    const track = await findFile(asset.id, "audio_track");
    expect(track).not.toBeNull(); // a seekable copy is kept for playback
    expect(track!.content_type).toBe("audio/mp4");
    await storage().withLocalFile(original.key, async (file) => expect(readFileSync(file).equals(readFileSync(mediaFiles.tone()))).toBe(true)); // the original is untouched
  });

  test("a pause in the recording starts a new moment, and moments carry recording times", async () => {
    const speech = new FakeSpeech([
      { text: "I called my sister today and it went on for a long while because there was a lot to say.", start_ms: 0, end_ms: 4000, confidence: 0.9 },
      { text: "She is moving to Lisbon in the spring, which I did not expect at all, and I am happy for her.", start_ms: 4100, end_ms: 8000, confidence: 0.9 },
      { text: "Different subject now, the garden needs work before the frost and I keep putting it off.", start_ms: 12_000, end_ms: 16_000, confidence: 0.9 },
    ]);
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: speech }, () => process(entry));

    const moments = await activeMoments(entry);
    expect(moments).toHaveLength(2);
    expect([moments[0]!.start_ms, moments[0]!.end_ms]).toEqual([0, 8000]);
    expect([moments[1]!.start_ms, moments[1]!.end_ms]).toEqual([12_000, 16_000]);
  });

  test("word times let a moment that starts mid-segment know where it starts in the recording", async () => {
    const one = "I walked along the river this morning and thought for a long while about whether to take the job in Lisbon or stay where I am for another year";
    const two = "On a completely different subject the garden needs work before the frost arrives and I really should stop putting it off every single weekend";
    const text = `${one}. ${two}.`;
    const words = text.replaceAll(".", "").split(/\s+/).map((word, i) => ({ text: word, start_ms: i * 400, end_ms: i * 400 + 350 }));
    const speech = new FakeSpeech([{ text, start_ms: 0, end_ms: words.at(-1)!.end_ms, confidence: 0.9, words }]);
    const llm = new FakeLlm(() => ({
      moments: [
        { first_sentence: 1, last_sentence: 1, label: "the Lisbon job" },
        { first_sentence: 2, last_sentence: 2, label: "the garden" },
      ],
    }));

    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: speech, llm }, () => process(entry));

    const transcript = await currentTranscriptOf(await firstAsset(entry));
    expect(transcript.segments.length).toBeGreaterThan(5); // timing is kept every few words, not once per segment
    for (const span of transcript.segments) expect(span.end_char).toBeGreaterThan(span.start_char);

    const [first, second] = await activeMoments(entry);
    expect(first!.start_ms).toBe(0);
    // The second sentence starts at word 29; its span starts within eight words of that.
    expect(Math.abs(second!.start_ms! - 29 * 400)).toBeLessThanOrEqual(8 * 400);
    expect(second!.start_ms!).toBeGreaterThan(20 * 400);
    expect(second!.end_ms).toBe(words.at(-1)!.end_ms);
  });

  test("a long recording is cut into chunks and their times are offset", async () => {
    await withRule("normalize", { speech_chunk_seconds: 1 }, async () => {
      const speech = new FakeSpeech([{ text: "Chunk words.", start_ms: 100, end_ms: 900, confidence: 0.9 }]);
      const entry = await mediaEntry("audio", mediaFiles.tone(3), "audio/mp4", "voice");
      await ai.with({ speech_to_text: speech }, () => process(entry));

      const { segments } = await currentTranscriptOf(await firstAsset(entry));
      expect(speech.calls).toBeGreaterThanOrEqual(3);
      expect(segments[0]!.start_ms).toBe(100);
      expect(segments[1]!.start_ms!).toBeGreaterThan(1000);
      expect(segments[2]!.start_ms!).toBeGreaterThan(segments[1]!.start_ms!);
    });
  });

  test("video keeps its extracted audio beside the original and is transcribed from it", async () => {
    const speech = new FakeSpeech([{ text: "Talking to the camera.", start_ms: 0, end_ms: 1500, confidence: 0.9 }]);
    const entry = await mediaEntry("video", mediaFiles.video(), "video/mp4", "video");
    await ai.with({ speech_to_text: speech }, () => process(entry));

    const asset = await firstAsset(entry);
    expect((await findFile(asset.id, "audio_track"))!.content_type).toBe("audio/mp4");
    expect((await findFile(asset.id, "original"))!.content_type).toBe("video/mp4"); // the original is untouched
    expect((await currentTranscriptOf(asset)).text).toBe("Talking to the camera.");
  });

  test("a video with no audio fails clearly and is still safely stored", async () => {
    const entry = await mediaEntry("video", mediaFiles.silentVideo(), "video/mp4", "video");
    const processed = await ai.with({ speech_to_text: new FakeSpeech([]) }, () => process(entry));

    expect(processed.status).toBe("failed");
    expect(processed.status_detail).toMatch("no audio track");
    const asset = await firstAsset(entry);
    expect(asset.status).toBe("failed");
    expect(await storage().stat((await findFile(asset.id, "original"))!.key)).not.toBeNull();
    expect((await runsOf(entry, "normalize"))[0]!.status).toBe("failed");
  });

  test("a photographed page is read and each unsure word is located in the text", async () => {
    const vision = new FakeVision("Tuesday. Met Aviv for coffee near the old port.\nAviv seemed tired.", [
      { text: "Aviv", reason: "smudged" },
      { text: "Aviv", reason: "smudged" },
      { text: "not on the page", reason: "x" },
    ]);
    const entry = await mediaEntry("image", mediaFiles.page(), "image/png", "photo");
    await ai.with({ vision }, () => process(entry));

    const transcript = await currentTranscriptOf(await firstAsset(entry));
    expect(transcript.source).toBe("machine");
    expect(transcript.uncertain.map((span) => [span.start_char, span.end_char])).toEqual([[13, 17], [48, 52]]);
    for (const span of transcript.uncertain) expect(transcript.text.slice(span.start_char, span.end_char)).toBe("Aviv");
    expect(Number((await runsOf(entry, "normalize"))[0]!.cost_usd)).toBe(0.001);
  });

  test("with no speech model the entry is kept, marked failed, and succeeds on retry once one exists", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    let processed = await process(entry);

    expect(processed.status).toBe("failed");
    expect(processed.status_detail).toMatch("No speech-to-text model is configured");
    expect((await firstAsset(entry)).status).toBe("failed");

    const speech = new FakeSpeech([{ text: "Now it works.", start_ms: 0, end_ms: 900, confidence: 0.9 }]);
    processed = await ai.with({ speech_to_text: speech }, () => process(entry));
    expect(processed.status).toBe("ready");
    expect(processed.status_detail).toBeNull();
    expect(await currentText(entry.id)).toBe("Now it works.");
  });

  test("a provider outage is retried by the job and never loses the entry", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    const asset = await firstAsset(entry);

    await ai.with({ speech_to_text: new Unavailable() }, async () => {
      await expect(process(entry)).rejects.toThrow(TransientError);
      expect((await firstAsset(entry)).status).toBe("stored");
      // The failed job waits for its retry, and nothing further down the chain ran.
      expect(queue.retrying.map((job) => [job.name, job.attempt])).toEqual([[QUEUES.normalize, 1]]);
      expect(queue.ran).toEqual([QUEUES.normalize]);
    });
    expect((await reload(entry)).status).toBe("processing");
    expect(await storage().stat((await findFile(asset.id, "original"))!.key)).not.toBeNull();

    // The provider comes back: the retry finishes the entry.
    const speech = new FakeSpeech([{ text: "Back again.", start_ms: 0, end_ms: 900, confidence: 0.9 }]);
    await ai.with({ speech_to_text: speech }, () => queue.drain({ retry: true }));
    expect((await reload(entry)).status).toBe("ready");
    expect(await currentText(entry.id)).toBe("Back again.");
  });

  test("when the retries run out the entry is marked failed with the reason, still stored", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");

    await ai.with({ speech_to_text: new Unavailable() }, async () => {
      await enqueueProcessing(entry.id);
      await queue.drain({ retry: true });
    });

    expect(queue.ran).toHaveLength(RETRY_LIMIT + 1);
    const failed = await reload(entry);
    expect([failed.status, failed.status_detail]).toEqual(["failed", "Model is unavailable right now"]);
    expect(await count("files")).toBeGreaterThanOrEqual(1);
  });

  test("running again does no repeat work", async () => {
    const entry = await process(await textEntry(LONG));
    const moments = await count("moments");
    const runs = (await runsOf(entry)).length;

    await process(entry);
    expect(await count("moments")).toBe(moments);
    expect((await runsOf(entry)).length).toBe(runs); // not even another "skipped" connect run
  });

  test("an added note is processed without redoing the original, and moments stay in input order", async () => {
    const entry = await process(await textEntry("The first thing I wrote."));
    const [firstRun] = await runsOf(entry, "normalize");
    await addAsset(entry, { kind: "text", role: "addition", position: 1, body: "Context I added the next day." });
    await process(entry, { trigger: "addition" });

    expect((await activeMoments(entry)).map((moment) => moment.text)).toEqual(["The first thing I wrote.", "Context I added the next day."]);
    expect(await currentText(entry.id)).toBe("The first thing I wrote.\n\nContext I added the next day.");
    const normalizes = await runsOf(entry, "normalize");
    expect(normalizes).toHaveLength(2);
    expect(normalizes[0]!.id).toBe(firstRun!.id);
    expect((await runsOf(entry)).at(-1)!.trigger).toBe("addition");
  });

  test("a correction re-segments from the new text and keeps the old moments on record", async () => {
    const entry = await process(await textEntry(LONG));
    const oldIds = (await activeMoments(entry)).map((moment) => moment.id);
    const asset = await firstAsset(entry);
    await correctTranscript(await currentTranscriptOf(asset), LONG.replace("Dana", "Dalia"));
    await process(entry, { trigger: "correction" });

    expect((await activeMoments(entry))[0]!.text).toContain("Dalia");
    const kept = await db().selectFrom("moments").selectAll().where("id", "in", oldIds).where("active", "=", false).where("superseded_at", "is not", null).execute();
    expect(kept).toHaveLength(oldIds.length);
    expect((await firstAsset(entry)).body).toBe(LONG); // the raw input never changes
  });

  test("a forced re-run under a new rulebook version can be compared with the old run", async () => {
    const entry = await process(await textEntry(LONG));
    await db().insertInto("rulebooks").values({ pass: "segment", version: 2, instructions: "v2", params: json({ max_sentences: 1, min_chars_to_split: 10 }), checksum: "x" }).execute();
    await process(entry, { trigger: "rerun", force: ["segment"], versions: { segment: 2 } });

    const runs = await runsOf(entry, "segment");
    expect(runs.map((run) => run.rule_version)).toEqual(["segment@1", "segment@2"]);
    expect((runs[0]!.output as { moments: unknown[] }).moments).toHaveLength(2);
    expect((runs[1]!.output as { moments: unknown[] }).moments).toHaveLength(7);
    expect(await activeMoments(entry)).toHaveLength(7);
    expect(runs[1]!.trigger).toBe("rerun");
  });

  test("a forced normalise never buries your correction under a new machine reading", async () => {
    const vision = new FakeVision("Machine reading of the page.");
    const entry = await mediaEntry("image", mediaFiles.page(), "image/png", "photo");
    await ai.with({ vision }, async () => {
      await process(entry);
      await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), "My corrected reading of the page.");
      await process(entry, { trigger: "rerun", force: ["normalize"] });
    });

    expect(await currentText(entry.id)).toBe("My corrected reading of the page.");
    expect(await count("transcripts")).toBe(2);
  });
});

describe("one job per pass", () => {
  test("each pass runs as its own job, per input, in order", async () => {
    const entry = await textEntry("The first thing I wrote.");
    await addAsset(entry, { kind: "text", role: "addition", position: 1, body: "And a second input." });

    await enqueueProcessing(entry.id);
    expect(queue.ready.map((job) => job.name)).toEqual([QUEUES.normalize]); // only the first step is queued up front
    expect((await reload(entry)).status).toBe("saved");

    await queue.drain();
    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.normalize, QUEUES.segment, QUEUES.segment, QUEUES.extract, QUEUES.resolve, QUEUES.connect, QUEUES.propose]);
    expect((await runsOf(entry)).map((run) => [run.pass, run.asset_id !== null])).toEqual([
      ["normalize", true],
      ["normalize", true],
      ["segment", true],
      ["segment", true],
      ["extract", false],
      ["connect", false],
    ]);
    expect((await reload(entry)).status).toBe("ready");
  });

  test("a pass that fails retries alone: finished passes are not run again", async () => {
    const entry = await textEntry(LONG);
    const llm = new Unavailable();

    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id);
      await queue.drain();
    });
    // Normalize finished; segment hit the outage and is waiting on its retry.
    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment]);
    expect(queue.retrying.map((job) => job.name)).toEqual([QUEUES.segment]);
    expect((await reload(entry)).status).toBe("processing");

    await queue.drain({ retry: true });
    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment, QUEUES.segment, QUEUES.extract, QUEUES.resolve, QUEUES.connect, QUEUES.propose]);
    expect(await runsOf(entry, "normalize")).toHaveLength(1);
    expect((await reload(entry)).status).toBe("ready");
  });

  test("one input failing does not stop the others, and the entry says what failed", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await addAsset(entry, { kind: "text", role: "addition", position: 1, body: "A note that can still be read." });

    const processed = await process(entry); // no speech model configured
    expect(processed.status).toBe("failed");
    expect(processed.status_detail).toMatch("No speech-to-text model");
    expect((await assetsOf(entry)).map((asset) => asset.status)).toEqual(["failed", "transcribed"]);
    expect((await activeMoments(entry)).map((moment) => moment.text)).toEqual(["A note that can still be read."]);
  });

  test("an unexpected error marks the entry so it can be retried by hand, and is not retried by the queue", async () => {
    const entry = await textEntry(LONG);
    const llm = new FakeLlm(() => {
      throw new Error("a bug, not an outage");
    });
    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id);
      await queue.drain({ retry: true });
    });

    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment]);
    const failed = await reload(entry);
    expect([failed.status, failed.status_detail]).toEqual(["failed", "Processing stopped unexpectedly. Try again."]);
  });
});
