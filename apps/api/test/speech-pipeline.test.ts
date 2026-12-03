import { describe, expect, test } from "vitest";
import { ai, type SpokenWord } from "../src/ai";
import { db, json } from "../src/db";
import { currentRulebook, fetchRulebook } from "../src/domain/rulebooks";
import { FakeSpeech, FakeWordSpeech } from "./support/fake-ai";
import { activeMoments, currentTranscriptOf, firstAsset, mediaEntry, process, runsOf } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { queue } from "./support/setup";

// Normalize under rulebook v2, with a speech service that rates every word and
// finds paragraphs, and the same pass under v1, which must behave as before.

const word = (text: string, start_ms: number, end_ms: number, confidence: number): SpokenWord => ({ text, start_ms, end_ms, confidence });

/** "I called my sister. She is moving to Lisbin." / "The garden needs work." */
const WORDS = [
  word("I", 0, 200, 0.99), word("called", 200, 600, 0.98), word("my", 600, 800, 0.97), word("sister.", 800, 1800, 0.95),
  word("She", 2000, 2400, 0.96), word("is", 2400, 2600, 0.99), word("moving", 2600, 3000, 0.97), word("to", 3000, 3200, 0.35), word("Lisbin.", 3200, 4200, 0.21),
  word("The", 5000, 5200, 0.99), word("garden", 5200, 5800, 0.6), word("needs", 5800, 6200, 0.97), word("work.", 6200, 7000, 0.96),
];
const TEXT = "I called my sister. She is moving to Lisbin.\n\nThe garden needs work.";

/** Changes one rulebook version's parameters in the database, as a test of the rules. */
async function withParams<T>(version: number | null, params: Record<string, unknown>, work: () => Promise<T>): Promise<T> {
  const rulebook = version ? await fetchRulebook("normalize", version) : await currentRulebook("normalize");
  await db().updateTable("rulebooks").set({ params: json({ ...rulebook.params, ...params }) }).where("id", "=", rulebook.id).execute();
  return work();
}

describe("normalize under rulebook v2", () => {
  test("v2 is the active rulebook and v1 stays on record", async () => {
    expect((await currentRulebook("normalize")).version).toBe(2);
    expect((await fetchRulebook("normalize", 1)).active).toBe(false);
  });

  test("a long recording goes whole to a service that takes whole files, and in chunks to one that does not", async () => {
    await withParams(null, { speech_chunk_seconds: 1 }, async () => {
      const whole = new FakeWordSpeech(WORDS, [0, 9]);
      const entry = await mediaEntry("audio", mediaFiles.tone(3), "audio/mp4", "voice");
      await ai.with({ speech_to_text: whole }, () => process(entry));

      expect(whole.calls).toBe(1);
      expect(Math.abs(whole.files[0]!.duration_ms! - 3000)).toBeLessThanOrEqual(200); // the whole seekable copy, not a piece
      const [run] = await runsOf(entry, "normalize");
      expect(run!.rule_version).toBe("normalize@2");
      expect((run!.output as { whole_file: boolean; chunks: unknown[] }).whole_file).toBe(true);
      expect((run!.output as { chunks: unknown[] }).chunks).toHaveLength(1);

      // A service that does not say it takes whole files (whisper-1) is still sent chunks.
      const chunked = new FakeWordSpeech(WORDS, [0, 9], "fake", false);
      const other = await mediaEntry("audio", mediaFiles.tone(3), "audio/mp4", "voice");
      await ai.with({ speech_to_text: chunked }, () => process(other));
      expect(chunked.calls).toBeGreaterThanOrEqual(3);
      expect(chunked.files.every((file) => file.duration_ms! <= 1200)).toBe(true);
      expect((await runsOf(other, "normalize"))[0]!.output).toMatchObject({ whole_file: false });

      const speech = new FakeSpeech([{ text: "Chunk words.", start_ms: 100, end_ms: 900, confidence: 0.9 }]);
      const third = await mediaEntry("audio", mediaFiles.tone(3), "audio/mp4", "voice");
      await ai.with({ speech_to_text: speech }, () => process(third));
      expect(speech.calls).toBeGreaterThanOrEqual(3);
    });
  });

  test("unsure words are flagged one by one, neighbours merged into one span, each with its exact place, a reason and its lowest confidence", async () => {
    const speech = new FakeWordSpeech(WORDS, [0, 9]);
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: speech }, () => process(entry));

    const transcript = await currentTranscriptOf(await firstAsset(entry));
    expect(transcript.text).toBe(TEXT);
    // The fake is not one of the named services, so the rulebook's default threshold (0.5) applies:
    // "to" (0.35) and "Lisbin." (0.21) are next to each other and become one span; "garden" (0.6) is not flagged.
    expect(transcript.uncertain).toEqual([{ start_char: TEXT.indexOf("to Lisbin."), end_char: TEXT.indexOf("to Lisbin.") + "to Lisbin.".length, text: "to Lisbin.", reason: "hard to hear", confidence: 0.21 }]);
    for (const span of transcript.uncertain) expect(transcript.text.slice(span.start_char, span.end_char)).toBe(span.text);
  });

  test("each service is judged by its own vendor's threshold", async () => {
    const flagged = async (provider: string) => {
      const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
      await ai.with({ speech_to_text: new FakeWordSpeech(WORDS, [0, 9], provider) }, () => process(entry));
      return (await currentTranscriptOf(await firstAsset(entry))).uncertain.map((span) => span.text);
    };
    // Deepgram suggests 0.65 for its calibrated scores; AssemblyAI's guide uses 0.4.
    expect(await flagged("deepgram")).toEqual(["to Lisbin.", "garden"]);
    expect(await flagged("assemblyai")).toEqual(["to Lisbin."]);
    const rulebook = await currentRulebook("normalize");
    expect(rulebook.params.speech_word_min_confidence).toEqual({ assemblyai: 0.4, deepgram: 0.65, default: 0.5 });
  });

  test("flagged neighbours are not merged across a paragraph break", async () => {
    const words = WORDS.map((one, index) => (index === 8 || index === 9 ? { ...one, confidence: 0.1 } : one));
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: new FakeWordSpeech(words, [0, 9]) }, () => process(entry));
    const { text, uncertain } = await currentTranscriptOf(await firstAsset(entry));
    expect(uncertain.map((span) => [span.text, span.confidence])).toEqual([["to Lisbin.", 0.1], ["The", 0.1]]);
    for (const span of uncertain) expect(text.slice(span.start_char, span.end_char)).toBe(span.text);
  });

  test("paragraph breaks reach the transcript and the moments, and every timing span still points at the right words and times", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: new FakeWordSpeech(WORDS, [0, 9]) }, () => process(entry));

    const transcript = await currentTranscriptOf(await firstAsset(entry));
    // Timing every eight words, never across a paragraph, from the words' own times.
    expect(transcript.segments.map((span) => [transcript.text.slice(span.start_char, span.end_char), span.start_ms, span.end_ms])).toEqual([
      ["I called my sister. She is moving to", 0, 3200],
      ["Lisbin.", 3200, 4200],
      ["The garden needs work.", 5000, 7000],
    ]);

    // With no language model, moments follow the paragraphs. (The rules leave a
    // text this short whole, so the test lets them split it.)
    const rules = await currentRulebook("segment");
    await db().updateTable("rulebooks").set({ params: json({ ...rules.params, min_chars_to_split: 10 }) }).where("id", "=", rules.id).execute();
    await process(entry, { trigger: "rerun", force: ["segment"] });
    const moments = await activeMoments(entry);
    expect(moments.map((moment) => [moment.text, moment.start_ms, moment.end_ms])).toEqual([
      ["I called my sister. She is moving to Lisbin.", 0, 4200],
      ["The garden needs work.", 5000, 7000],
    ]);
  });

  test("the run records the provider, model, usage, cost and the provider's whole answer", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: new FakeWordSpeech(WORDS, [0, 9]) }, () => process(entry));
    const [run] = await runsOf(entry, "normalize");
    expect([run!.provider, run!.model, run!.usage, Number(run!.cost_usd)]).toEqual(["fake", "fake-words", { audio_seconds: 7 }, 0.0004]);
    expect((run!.output as { chunks: { offset_ms: number; response: unknown }[] }).chunks).toEqual([{ offset_ms: 0, response: { ok: true } }]);
  });

  test("a whole-file service without word confidence is flagged by segment, as before", async () => {
    const unrated = WORDS.map(({ confidence: _c, ...rest }) => rest);
    const speech = new FakeWordSpeech(unrated, [0, 9], "fake", true, [
      { text: "I called my sister. She is moving to Lisbin.", start_ms: 0, end_ms: 4200, confidence: 0.3, words: unrated.slice(0, 9) },
      { text: "The garden needs work.", start_ms: 5000, end_ms: 7000, confidence: 0.9, words: unrated.slice(9) },
    ]);
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: speech }, () => process(entry));
    const { text, uncertain } = await currentTranscriptOf(await firstAsset(entry));
    expect(text).toBe("I called my sister. She is moving to Lisbin. The garden needs work.");
    expect(uncertain).toEqual([{ start_char: 0, end_char: 44, text: "I called my sister. She is moving to Lisbin.", reason: "hard to hear", confidence: 0.3 }]);
  });
});

describe("review fixes", () => {
  test("a few unrated words keep the recording word by word: paragraph breaks stay and low words are still flagged", async () => {
    const some = WORDS.map((one, index) => (index === 1 || index === 10 ? { text: one.text, start_ms: one.start_ms, end_ms: one.end_ms } : one));
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: new FakeWordSpeech(some, [0, 9]) }, () => process(entry));
    const { text, uncertain } = await currentTranscriptOf(await firstAsset(entry));
    expect(text).toBe(TEXT);
    expect(uncertain.map((span) => [span.text, span.confidence])).toEqual([["to Lisbin.", 0.21]]);
  });

  test("the job's stop signal reaches the speech service, and the detected language is in the run", async () => {
    const speech = new FakeWordSpeech(WORDS, [0, 9]);
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: speech }, () => process(entry));
    const signal = speech.options[0]!.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    // The job's own signal reaches it (through the entry lock's, which also stops on a lost lock).
    expect(signal!.aborted).toBe(false);
    queue.stoppers[0]!.abort();
    expect(signal!.aborted).toBe(true);
    expect(speech.options[0]!.ledger).toBeDefined(); // somewhere to record what it leaves at the vendor
    expect((await runsOf(entry, "normalize"))[0]!.output).toMatchObject({ language: "en" });
  });
});

describe("normalize under rulebook v1", () => {
  test("an entry processed under normalize@1 is chunked, joined and flagged by segment exactly as before, whatever the service", async () => {
    await withParams(1, { speech_chunk_seconds: 1 }, async () => {
      // Real-shaped output: each paragraph's segment is rated by its weakest word.
      const speech = new FakeWordSpeech(WORDS, [0, 9], "assemblyai");
      const entry = await mediaEntry("audio", mediaFiles.tone(3), "audio/mp4", "voice");
      await ai.with({ speech_to_text: speech }, () => process(entry, { versions: { normalize: 1 } }));

      expect(speech.calls).toBeGreaterThanOrEqual(3); // cut into chunks, though the service takes whole files
      const [run] = await runsOf(entry, "normalize");
      expect(run!.rule_version).toBe("normalize@1");
      expect(run!.output).not.toHaveProperty("whole_file"); // v1's output, as before

      const { text, uncertain, segments } = await currentTranscriptOf(await firstAsset(entry));
      const once = "I called my sister. She is moving to Lisbin. The garden needs work.";
      expect(text.startsWith(`${once} ${once}`)).toBe(true); // segments joined by spaces, no paragraph breaks
      expect(text).not.toContain("\n");
      // Whole segments flagged by their weakest word, so the low "Lisbin." is never missed; no word-by-word flags.
      expect(uncertain[0]).toEqual({ start_char: 0, end_char: 44, text: "I called my sister. She is moving to Lisbin.", reason: "hard to hear", confidence: 0.21 });
      expect(uncertain.every((span) => span.text === "I called my sister. She is moving to Lisbin.")).toBe(true); // "garden" (0.6) is above 0.5
      expect(segments[0]!.confidence).toBe(0.21);
    });
  });
});
