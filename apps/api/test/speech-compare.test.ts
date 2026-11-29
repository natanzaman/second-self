import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AiError, type SpokenWord } from "../src/ai";
import { apiRoot, config } from "../src/config";
import { db } from "../src/db";
import { compareSpeech, inputAudio, normalizeRules, wordErrors, type CompareReport } from "../src/pipeline/speech-compare";
import { FakeSpeech, FakeWordSpeech } from "./support/fake-ai";
import { count, firstAsset, mediaEntry, reload } from "./support/helpers";
import { mediaFiles } from "./support/media-files";

// The speech comparison: the same recording through several services, side by
// side, with no entry changed. The services here are fakes.

const word = (text: string, start_ms: number, end_ms: number, confidence: number): SpokenWord => ({ text, start_ms, end_ms, confidence });
const words = (text: string, low: Record<string, number> = {}) =>
  text.split(" ").map((one, index) => word(one, index * 400, index * 400 + 350, low[one] ?? 0.97));

const A = words("I called my sister. She is moving to Lisbin. The garden needs work.", { to: 0.35, "Lisbin.": 0.21 });
const B = words("I called my sister. She's moving to Lisbon. The garden needs work.");
const REFERENCE = "I called my sister, she is moving to Lisbon.\nThe garden needs work!";

class Broken {
  readonly provider = "broken";
  readonly model = "broken-1";
  readonly wholeFiles = true;
  async transcribe(): Promise<never> {
    throw new AiError("Broken rejected the request (401)");
  }
}

/** The names in a folder, or none when it does not exist. */
const listing = (folder: string) => (existsSync(folder) ? readdirSync(folder).sort() : []);
/** The app's temporary folders (ffmpeg's audio copies) in the system's temp directory. */
const scratch = () => readdirSync(os.tmpdir()).filter((name) => name.startsWith("second-self-")).sort();
/** Every file under a folder, with a hash of its contents. */
function snapshot(folder: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of listing(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files[path.relative(folder, full)] = createHash("sha256").update(readFileSync(full)).digest("hex");
    }
  };
  walk(folder);
  return files;
}

let out: string;
beforeEach(() => {
  out = mkdtempSync(path.join(os.tmpdir(), "speech-compare-"));
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

describe("word error rate", () => {
  test("counts substitutions, deletions and insertions against the reference, ignoring case and punctuation", () => {
    expect(wordErrors("the cat sat", "The cat sat.")).toMatchObject({ substitutions: 0, deletions: 0, insertions: 0, reference_words: 3, rate: 0 });
    expect(wordErrors("the cat sat on the mat", "the bat sat on mat today")).toMatchObject({ substitutions: 1, deletions: 1, insertions: 1, reference_words: 6, rate: 0.5 });
    // Each hypothesis word is marked right or wrong, by its place in the text.
    expect(wordErrors("she is here", "She's here.").words.map((one) => [one.text, one.correct])).toEqual([["She's", false], ["here.", true]]);
  });
});

describe("the comparison", () => {
  test("runs one recording through each service and writes a JSON and a readable report, with differences and the reference check", async () => {
    const assemblyai = new FakeWordSpeech(A, [0, 9], "assemblyai");
    const deepgram = new FakeWordSpeech(B, [0, 9], "deepgram");
    const whisper = new FakeSpeech([{ text: "I called my sister. She is moving to Lisbon.", start_ms: 0, end_ms: 3000, confidence: 0.4 }]);

    const { json, text, report } = await compareSpeech({
      file: mediaFiles.tone(),
      providers: [
        { name: "assemblyai", speech: assemblyai },
        { name: "deepgram", speech: deepgram },
        { name: "openai", speech: whisper },
        { name: "broken", speech: new Broken() },
        { name: "elsewhere", error: "ELSEWHERE_API_KEY is not set" },
      ],
      reference: REFERENCE,
      rules: normalizeRules(),
      outDir: out,
      now: new Date("2026-11-29T10:00:00Z"),
    });

    expect(path.dirname(json)).toBe(path.dirname(text));
    expect(path.dirname(json).startsWith(out)).toBe(true);
    expect(path.basename(path.dirname(json))).toBe("2026-11-29T10-00-00-tone-2");
    expect(JSON.parse(readFileSync(json, "utf8"))).toEqual(JSON.parse(JSON.stringify(report)));
    expect(assemblyai.calls).toBe(1); // the whole recording in one request
    expect(whisper.calls).toBe(1); // a short recording is one chunk

    const [first, second, third, broken, missing] = report.providers;
    expect(first).toMatchObject({
      name: "assemblyai",
      provider: "assemblyai",
      model: "fake-words",
      ok: true,
      whole_file: true,
      text: "I called my sister. She is moving to Lisbin.\n\nThe garden needs work.",
      word_count: 13,
      audio_seconds: 7,
      cost_usd: 0.0004,
      flagged: [{ text: "to Lisbin.", confidence: 0.21, reason: "hard to hear" }],
      wer: { substitutions: 1, deletions: 0, insertions: 0, reference_words: 13, rate: 0.077 },
      // "to" was flagged and right; "Lisbin." was flagged and wrong, the only wrong word.
      confidence_check: { flagged_words: 2, flagged_wrong: 1, wrong_words: 1, wrong_flagged: 1 },
    });
    expect(first!.elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(second).toMatchObject({ name: "deepgram", ok: true, flagged: [], wer: { substitutions: 1, deletions: 1, insertions: 0, rate: 0.154 }, confidence_check: { flagged_words: 0, wrong_words: 1, wrong_flagged: 0 } });
    expect(third).toMatchObject({ name: "openai", ok: true, whole_file: false, flagged: [{ text: "I called my sister. She is moving to Lisbon.", confidence: 0.4 }], wer: { deletions: 4 } });
    expect(broken).toMatchObject({ name: "broken", ok: false, error: "Broken rejected the request (401)" });
    expect(missing).toMatchObject({ name: "elsewhere", ok: false, error: "ELSEWHERE_API_KEY is not set" });

    // Where the services' texts differ, word by word.
    const pair = report.differences.find((difference) => difference.a === "assemblyai" && difference.b === "deepgram")!;
    expect(pair.places).toEqual([
      { word: 4, a: "She is", b: "She's" },
      { word: 8, a: "Lisbin.", b: "Lisbon." },
    ]);
    expect(report.differences.map((difference) => `${difference.a}/${difference.b}`)).toEqual(["assemblyai/deepgram", "assemblyai/openai", "deepgram/openai"]);

    const readable = readFileSync(text, "utf8");
    for (const expected of ["assemblyai", "deepgram", "openai", "Word error rate: 7.7%", '"to Lisbin." (0.21)', "Broken rejected the request (401)", "She is | She's"]) {
      expect(readable).toContain(expected);
    }
  });

  test("without a reference there is no error rate, and nothing is written outside the output folder", async () => {
    const defaultFolder = path.join(apiRoot(), "tmp/speech-compare");
    const before = { defaults: listing(defaultFolder), temp: scratch(), media: listing(path.dirname(mediaFiles.tone())) };
    const { report, json, text } = await compareSpeech({
      file: mediaFiles.tone(),
      providers: [{ name: "assemblyai", speech: new FakeWordSpeech(A, [0, 9], "assemblyai") }],
      rules: normalizeRules(),
      outDir: out,
    });
    expect(report.providers[0]).not.toHaveProperty("wer");
    expect(report.reference_words).toBeNull();

    // The output folder holds one run's folder with its two reports, and nothing else changed:
    // not the default report folder, not the folder of the recording, and no temporary audio is left.
    const runs = readdirSync(out);
    expect(runs).toHaveLength(1);
    expect(readdirSync(path.join(out, runs[0]!)).sort()).toEqual(["compare.json", "compare.txt"]);
    expect([path.dirname(json), path.dirname(text)]).toEqual([path.join(out, runs[0]!), path.join(out, runs[0]!)]);
    expect({ defaults: listing(defaultFolder), temp: scratch(), media: listing(path.dirname(mediaFiles.tone())) }).toEqual(before);
  });

  test("a stored recording is compared without changing its entry", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    const asset = await firstAsset(entry);
    const before = { entries: await count("entries"), transcripts: await count("transcripts"), runs: await count("pipeline_runs"), files: await count("files") };
    const stored = snapshot(config().storage.root);
    expect(Object.keys(stored)).toHaveLength(1); // the original recording

    const speech = new FakeWordSpeech(A, [0, 9], "assemblyai");
    let report: CompareReport | null = null;
    await inputAudio(asset.id, async (file, label) => {
      expect(existsSync(file)).toBe(true);
      expect(label).toBe(`input-${asset.id}`);
      report = (await compareSpeech({ file, label, providers: [{ name: "assemblyai", speech }], rules: normalizeRules(), outDir: out })).report;
    });

    expect(report!.providers[0]!.ok).toBe(true);
    expect({ entries: await count("entries"), transcripts: await count("transcripts"), runs: await count("pipeline_runs"), files: await count("files") }).toEqual(before);
    expect(snapshot(config().storage.root)).toEqual(stored); // storage: the same files, byte for byte, and no new ones
    expect((await reload(entry)).status).toBe(entry.status);
    expect((await db().selectFrom("assets").select("status").where("id", "=", asset.id).executeTakeFirstOrThrow()).status).toBe(asset.status);
    await expect(inputAudio(asset.id + 999, async () => undefined)).rejects.toThrow(`There is no input ${asset.id + 999}`);
  });

  test("the rules come from the newest normalize rulebook on disk, so no database is needed", () => {
    expect(normalizeRules().params).toMatchObject({ speech_whole_file: true, speech_word_min_confidence: { assemblyai: 0.4, deepgram: 0.65 } });
  });
});
