import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AiError, NotConfigured, TransientError, ai } from "../src/ai";
import { AssemblyAiProvider } from "../src/ai/providers/assemblyai";
import { DeepgramProvider } from "../src/ai/providers/deepgram";
import { resetConfig } from "../src/config";
import { mediaFiles } from "./support/media-files";

// The two dedicated speech services against a local stand-in for each API.
// This checks what we send and how we read what comes back, from the vendors'
// documentation (read 2026-11-29); it does not prove the real services accept
// it. Neither was called live: there were no keys, and their hosts were not
// reachable from where this was written.

interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

let server: Server;
let base: string;
let requests: Recorded[];
let respond: (request: Recorded) => { status?: number; body: unknown };
const saved = { ...process.env };
const SPEECH_KEYS = [
  "ASSEMBLYAI_API_KEY", "SECOND_SELF_ASSEMBLYAI_BASE_URL", "ASSEMBLYAI_BASE_URL",
  "DEEPGRAM_API_KEY", "SECOND_SELF_DEEPGRAM_BASE_URL", "DEEPGRAM_API_URL", "DEEPGRAM_HOST",
  "OPENAI_API_KEY", "AI_SPEECH_TO_TEXT",
];

/** Words a journal must never leak into an error or a log line. */
const SECRET = "Lisbin";

beforeEach(async () => {
  requests = [];
  server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk) => chunks.push(chunk));
    incoming.on("end", () => {
      const url = new URL(incoming.url!, "http://stand-in");
      const recorded = { method: incoming.method!, path: url.pathname, query: url.searchParams, headers: incoming.headers, body: Buffer.concat(chunks) };
      requests.push(recorded);
      const { status = 200, body } = respond(recorded);
      outgoing.writeHead(status, { "content-type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Whatever the owner's shell holds, each test starts from none of it.
  for (const key of SPEECH_KEYS) delete process.env[key];
  process.env.ASSEMBLYAI_API_KEY = "aai-test-key";
  process.env.SECOND_SELF_ASSEMBLYAI_BASE_URL = base;
  process.env.DEEPGRAM_API_KEY = "dg-test-key";
  process.env.SECOND_SELF_DEEPGRAM_BASE_URL = base;
});

afterEach(async () => {
  process.env = { ...saved };
  resetConfig();
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

const failure = (work: Promise<unknown>) => work.then(() => new Error("expected a failure"), (caught: unknown) => caught as Error);

/** Everything written to the console or the process streams while `work` runs. */
async function captured(work: () => Promise<unknown>): Promise<string[]> {
  const written: string[] = [];
  const spies = [
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
    ...(["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void written.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))),
    ),
  ];
  try {
    await work().catch(() => undefined);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return written;
}

// --- AssemblyAI ------------------------------------------------------------------

const AAI_WORDS = [
  { text: "I", start: 0, end: 200, confidence: 0.99, speaker: null },
  { text: "called", start: 200, end: 600, confidence: 0.98, speaker: null },
  { text: "my", start: 600, end: 800, confidence: 0.97, speaker: null },
  { text: "sister.", start: 800, end: 1800, confidence: 0.95, speaker: null },
  { text: "She", start: 2000, end: 2400, confidence: 0.96, speaker: null },
  { text: "is", start: 2400, end: 2600, confidence: 0.99, speaker: null },
  { text: "moving", start: 2600, end: 3000, confidence: 0.97, speaker: null },
  { text: "to", start: 3000, end: 3200, confidence: 0.35, speaker: null },
  { text: "Lisbin.", start: 3200, end: 4200, confidence: 0.21, speaker: null },
  { text: "The", start: 5000, end: 5200, confidence: 0.99, speaker: null },
  { text: "garden", start: 5200, end: 5800, confidence: 0.98, speaker: null },
  { text: "needs", start: 5800, end: 6200, confidence: 0.97, speaker: null },
  { text: "work.", start: 6200, end: 7000, confidence: 0.96, speaker: null },
];
const AAI_TEXT = "I called my sister. She is moving to Lisbin. The garden needs work.";

const completed = (extra: Record<string, unknown> = {}) => ({
  id: "tr_1",
  status: "completed",
  speech_model_used: "assemblyai-stt-3-7",
  language_code: "en",
  audio_duration: 7,
  audio_url: "https://cdn.assemblyai.com/upload/secret-upload-id",
  confidence: 0.9,
  text: AAI_TEXT,
  words: AAI_WORDS,
  ...extra,
});
const paragraphs = () => ({
  id: "tr_1",
  confidence: 0.9,
  audio_duration: 7,
  paragraphs: [
    { text: "I called my sister. She is moving to Lisbin.", start: 0, end: 4200, confidence: 0.85, words: AAI_WORDS.slice(0, 9) },
    { text: "The garden needs work.", start: 5000, end: 7000, confidence: 0.97, words: AAI_WORDS.slice(9) },
  ],
});

/** A stand-in AssemblyAI: upload, submit, `polls` answers to GET in turn, paragraphs, delete. */
function assemblyAi(options: { polls?: unknown[]; deleteStatus?: number; overrides?: (request: Recorded) => { status?: number; body: unknown } | undefined } = {}) {
  const polls = [...(options.polls ?? [{ id: "tr_1", status: "queued" }, { id: "tr_1", status: "processing" }, completed()])];
  respond = (request) => {
    const override = options.overrides?.(request);
    if (override) return override;
    if (request.method === "POST" && request.path === "/v2/upload") return { body: { upload_url: "https://cdn.assemblyai.com/upload/secret-upload-id" } };
    if (request.method === "POST" && request.path === "/v2/transcript") return { body: { id: "tr_1", status: "queued" } };
    if (request.method === "GET" && request.path === "/v2/transcript/tr_1") return { body: polls.length > 1 ? polls.shift() : polls[0] };
    if (request.method === "GET" && request.path === "/v2/transcript/tr_1/paragraphs") return { body: paragraphs() };
    if (request.method === "DELETE" && request.path === "/v2/transcript/tr_1") return { status: options.deleteStatus ?? 200, body: { id: "tr_1", status: "completed", text: "", words: [] } };
    return { status: 404, body: { error: "Not found" } };
  };
}

const fast = { pollMs: 1, maxPollMs: 4, maxWaitMs: 2000 };
const route = (request: Recorded) => `${request.method} ${request.path}`;

describe("AssemblyAI", () => {
  test("uploads the file, submits it, polls until done, reads words and paragraphs, then deletes the transcript", async () => {
    assemblyAi();
    const file = mediaFiles.tone();
    const result = await new AssemblyAiProvider("assemblyai-stt-3-7", fast).transcribe(file, { contentType: "audio/mp4" });

    expect(requests.map(route)).toEqual([
      "POST /v2/upload",
      "POST /v2/transcript",
      "GET /v2/transcript/tr_1",
      "GET /v2/transcript/tr_1",
      "GET /v2/transcript/tr_1",
      "GET /v2/transcript/tr_1/paragraphs",
      "DELETE /v2/transcript/tr_1",
    ]);
    // The key goes as it is in the Authorization header, with no Bearer prefix, on every request.
    expect(requests.map((request) => request.headers.authorization)).toEqual(Array(7).fill("aai-test-key"));

    const [upload, submit] = requests;
    expect(upload!.headers["content-type"]).toBe("application/octet-stream");
    expect(upload!.body.equals(readFileSync(file))).toBe(true);
    expect(submit!.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(submit!.body.toString())).toEqual({
      audio_url: "https://cdn.assemblyai.com/upload/secret-upload-id",
      speech_models: ["assemblyai-stt-3-7"],
      language_code: "en",
      punctuate: true,
      format_text: true,
      disfluencies: false,
    });

    expect(result.text).toBe(AAI_TEXT);
    expect(result.words).toHaveLength(13);
    expect(result.words![8]).toEqual({ text: "Lisbin.", start_ms: 3200, end_ms: 4200, confidence: 0.21 });
    expect(result.paragraph_starts).toEqual([0, 9]);
    expect(result.segments.map((segment) => [segment.text, segment.start_ms, segment.end_ms, segment.words!.length])).toEqual([
      ["I called my sister. She is moving to Lisbin.", 0, 4200, 9],
      ["The garden needs work.", 5000, 7000, 4],
    ]);
    expect([result.provider, result.model, result.language, result.duration_ms, result.usage, result.cost_usd]).toEqual([
      "assemblyai", "assemblyai-stt-3-7", "en", 7000, { audio_seconds: 7 }, 0.000408,
    ]);
    expect(new AssemblyAiProvider("assemblyai-stt-3-7").wholeFiles).toBe(true);
    // The provider's own answer is kept, but not the link to the uploaded audio.
    expect(JSON.stringify(result.raw)).not.toContain("secret-upload-id");
    expect((result.raw as { transcript: { words: unknown[] } }).transcript.words).toHaveLength(13);
  });

  test("a language given by the caller is sent instead of English", async () => {
    assemblyAi({ polls: [completed({ language_code: "de" })] });
    const result = await new AssemblyAiProvider("assemblyai-stt-3-7", fast).transcribe(mediaFiles.tone(), { language: "de" });
    expect(JSON.parse(requests[1]!.body.toString()).language_code).toBe("de");
    expect(result.language).toBe("de");
  });

  test("polling backs off, rides out a rate limit or an outage while it waits, and gives up as transient when the wait runs out", async () => {
    // A 429 and a 503 in the middle of polling are waited out, not thrown.
    let calls = 0;
    assemblyAi({
      overrides: (request) => {
        if (route(request) !== "GET /v2/transcript/tr_1") return undefined;
        calls += 1;
        if (calls === 1) return { status: 429, body: { error: "Too Many Requests" } };
        if (calls === 2) return { status: 503, body: { error: "down" } };
        if (calls < 5) return { body: { id: "tr_1", status: "processing" } };
        return { body: completed() };
      },
    });
    const result = await new AssemblyAiProvider("assemblyai-stt-3-7", fast).transcribe(mediaFiles.tone());
    expect(result.words).toHaveLength(13);
    expect(requests.at(-1)!.method).toBe("DELETE");

    // Never done within the bounded wait: transient, so the job retries later, and the transcript is still deleted.
    requests = [];
    assemblyAi({ polls: [{ id: "tr_1", status: "processing" }] });
    const started = Date.now();
    const error = await failure(new AssemblyAiProvider("assemblyai-stt-3-7", { pollMs: 1, maxPollMs: 5, maxWaitMs: 60 }).transcribe(mediaFiles.tone()));
    expect(error).toBeInstanceOf(TransientError);
    expect(error.message).toBe("AssemblyAI did not finish the transcript in time");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(requests.at(-1)!.method).toBe("DELETE");
    // The wait between polls grows: far fewer polls than 60 ms at one per millisecond.
    expect(requests.filter((request) => route(request) === "GET /v2/transcript/tr_1").length).toBeLessThan(40);
  });

  test("the default polling waits a few seconds between polls and a bounded total", () => {
    const provider = new AssemblyAiProvider("assemblyai-stt-3-7") as unknown as { timing: { pollMs: number; maxPollMs: number; maxWaitMs: number } };
    expect(provider.timing.pollMs).toBeGreaterThanOrEqual(3000);
    expect(provider.timing.maxPollMs).toBeLessThanOrEqual(30_000);
    expect(provider.timing.maxWaitMs).toBeLessThanOrEqual(2 * 60 * 60 * 1000);
  });

  test("a transcript the service failed is a plain failure that names no content, and it is deleted too", async () => {
    assemblyAi({ polls: [{ id: "tr_1", status: "error", error: `Transcoding failed near "${SECRET}"` }] });
    const error = await failure(new AssemblyAiProvider("assemblyai-stt-3-7", fast).transcribe(mediaFiles.tone()));
    expect(error).toBeInstanceOf(AiError);
    expect(error).not.toBeInstanceOf(TransientError);
    expect(error.message).toBe("AssemblyAI could not transcribe this recording (status error)");
    expect(String(error.stack)).not.toContain(SECRET);
    expect(requests.at(-1)!.method).toBe("DELETE");
  });

  test("a delete that fails is logged by type only and does not fail the entry", async () => {
    assemblyAi({ deleteStatus: 500 });
    let result: Awaited<ReturnType<AssemblyAiProvider["transcribe"]>> | null = null;
    const written = await captured(async () => {
      result = await new AssemblyAiProvider("assemblyai-stt-3-7", fast).transcribe(mediaFiles.tone());
    });
    expect(result!.text).toBe(AAI_TEXT);
    expect(written).toEqual(["AssemblyAI transcript was not deleted (500)"]);
  });

  test("nothing from the recording or its transcript is written to the console", async () => {
    assemblyAi();
    const written = await captured(() => new AssemblyAiProvider("assemblyai-stt-3-7", fast).transcribe(mediaFiles.tone()));
    expect(written).toEqual([]);
  });

  test("rate limits, timeouts and outages are transient; a rejection is plain and names only the status", async () => {
    const provider = new AssemblyAiProvider("assemblyai-stt-3-7", fast);
    for (const status of [408, 429, 500, 503]) {
      requests = [];
      assemblyAi({ overrides: (request) => (route(request) === "POST /v2/upload" ? { status, body: { error: `busy ${SECRET}` } } : undefined) });
      const error = await failure(provider.transcribe(mediaFiles.tone()));
      expect(error, String(status)).toBeInstanceOf(TransientError);
      expect(error.message).toBe(`AssemblyAI is unavailable right now (${status})`);
    }

    for (const status of [400, 401, 403, 422]) {
      requests = [];
      assemblyAi({ overrides: (request) => (route(request) === "POST /v2/transcript" ? { status, body: { error: `Bad audio_url near ${SECRET}` } } : undefined) });
      const error = await failure(provider.transcribe(mediaFiles.tone()));
      expect(error, String(status)).toBeInstanceOf(AiError);
      expect(error, String(status)).not.toBeInstanceOf(TransientError);
      expect(error.message).toBe(`AssemblyAI rejected the request (${status})`);
      expect(String(error.stack)).not.toContain(SECRET);
      expect(requests.map(route)).toEqual(["POST /v2/upload", "POST /v2/transcript"]); // nothing was created, so nothing to delete
    }

    // A paragraphs request that fails after the transcript was read: still deleted.
    requests = [];
    assemblyAi({ overrides: (request) => (route(request) === "GET /v2/transcript/tr_1/paragraphs" ? { status: 502, body: {} } : undefined) });
    expect(await failure(provider.transcribe(mediaFiles.tone()))).toBeInstanceOf(TransientError);
    expect(requests.at(-1)!.method).toBe("DELETE");

    // An answer that is not JSON is a plain failure.
    requests = [];
    assemblyAi({ overrides: (request) => (route(request) === "POST /v2/upload" ? { body: "<html>oops</html>" } : undefined) });
    const garbled = await failure(provider.transcribe(mediaFiles.tone()));
    expect([garbled instanceof TransientError, garbled.message]).toEqual([false, "AssemblyAI returned something that is not a valid answer"]);

    await new Promise((resolve) => server.close(resolve));
    const lost = await failure(provider.transcribe(mediaFiles.tone()));
    expect(lost).toBeInstanceOf(TransientError);
    expect(lost.message).toMatch(/^Could not reach AssemblyAI \(\w+\)$/);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  test("the key and the address come only from the app's own settings", () => {
    process.env.ASSEMBLYAI_BASE_URL = "http://shell.example";
    delete process.env.SECOND_SELF_ASSEMBLYAI_BASE_URL;
    expect((new AssemblyAiProvider("assemblyai-stt-3-7") as unknown as { baseUrl: string }).baseUrl).toBe("https://api.assemblyai.com");
    process.env.SECOND_SELF_ASSEMBLYAI_BASE_URL = "https://api.eu.assemblyai.com/";
    expect((new AssemblyAiProvider("assemblyai-stt-3-7") as unknown as { baseUrl: string }).baseUrl).toBe("https://api.eu.assemblyai.com");

    process.env.ASSEMBLYAI_API_KEY = "";
    expect(() => new AssemblyAiProvider("assemblyai-stt-3-7")).toThrow(NotConfigured);
    expect(() => new AssemblyAiProvider("assemblyai-stt-3-7")).toThrow("ASSEMBLYAI_API_KEY is not set");
  });
});

// --- Deepgram --------------------------------------------------------------------

const DG_WORDS = [
  ["i", "I", 0, 0.2, 0.99], ["called", "called", 0.2, 0.6, 0.98], ["my", "my", 0.6, 0.8, 0.97], ["sister", "sister.", 0.8, 1.8, 0.95],
  ["she", "She", 2.0, 2.4, 0.96], ["is", "is", 2.4, 2.6, 0.99], ["moving", "moving", 2.6, 3.0, 0.97], ["to", "to", 3.0, 3.2, 0.6], ["lisbin", "Lisbin.", 3.2, 4.2, 0.21],
  ["the", "The", 5.0, 5.2, 0.99], ["garden", "garden", 5.2, 5.8, 0.98], ["needs", "needs", 5.8, 6.2, 0.97], ["work", "work.", 6.2, 7.00000003, 0.96],
].map(([word, punctuated_word, start, end, confidence]) => ({ word, punctuated_word, start, end, confidence }));

const listened = () => ({
  metadata: { request_id: "req-1", sha256: "abc", created: "2026-11-29T10:00:00Z", duration: 7.04, channels: 1, models: ["m1"], model_info: { m1: { name: "general-nova-3", arch: "nova-3" } } },
  results: {
    channels: [
      {
        alternatives: [
          {
            transcript: AAI_TEXT,
            confidence: 0.97,
            words: DG_WORDS,
            paragraphs: {
              transcript: "\nI called my sister. She is moving to Lisbin.\n\nThe garden needs work.",
              paragraphs: [
                { sentences: [{ text: "I called my sister.", start: 0, end: 1.8 }, { text: "She is moving to Lisbin.", start: 2.0, end: 4.2 }], num_words: 9, start: 0, end: 4.2 },
                { sentences: [{ text: "The garden needs work.", start: 5.0, end: 7.0 }], num_words: 4, start: 5.0, end: 7.0 },
              ],
            },
          },
        ],
      },
    ],
  },
});

describe("Deepgram", () => {
  test("sends the file as the body of one request, with formatting and paragraphs on and the training opt-out set", async () => {
    respond = () => ({ body: listened() });
    const file = mediaFiles.tone();
    const result = await new DeepgramProvider("nova-3").transcribe(file, { contentType: "audio/mp4" });

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect([request!.method, request!.path]).toEqual(["POST", "/v1/listen"]);
    expect(request!.headers.authorization).toBe("Token dg-test-key");
    expect(request!.headers["content-type"]).toBe("audio/mp4");
    expect(request!.body.equals(readFileSync(file))).toBe(true);
    expect(Object.fromEntries(request!.query)).toEqual({
      model: "nova-3",
      language: "en",
      smart_format: "true",
      punctuate: "true",
      paragraphs: "true",
      mip_opt_out: "true",
    });

    expect(result.text).toBe(AAI_TEXT);
    expect(result.words!.map((word) => word.text).join(" ")).toBe(AAI_TEXT); // the punctuated form of each word
    expect(result.words![8]).toEqual({ text: "Lisbin.", start_ms: 3200, end_ms: 4200, confidence: 0.21 });
    expect(result.words![12]!.end_ms).toBe(7000); // seconds become whole milliseconds
    expect(result.paragraph_starts).toEqual([0, 9]);
    expect(result.segments.map((segment) => [segment.text, segment.start_ms, segment.end_ms])).toEqual([
      ["I called my sister. She is moving to Lisbin.", 0, 4200],
      ["The garden needs work.", 5000, 7000],
    ]);
    expect([result.provider, result.model, result.language, result.duration_ms, result.usage, result.cost_usd]).toEqual([
      "deepgram", "nova-3", "en", 7040, { audio_seconds: 7.04 }, 0.000505,
    ]);
    expect(new DeepgramProvider("nova-3").wholeFiles).toBe(true);
    expect(result.raw).toMatchObject({ metadata: { request_id: "req-1" } });
  });

  test("the opt-out is on every request, whatever the language, content type or outcome", async () => {
    const provider = new DeepgramProvider("nova-3");
    const outcomes = [{ body: listened() }, { status: 400, body: { err_msg: "bad" } }, { status: 503, body: {} }, { body: listened() }];
    respond = () => outcomes.shift()!;
    await provider.transcribe(mediaFiles.tone(), { language: "de" });
    await failure(provider.transcribe(mediaFiles.tone(), { contentType: "audio/mpeg" }));
    await failure(provider.transcribe(mediaFiles.video()));
    await new DeepgramProvider("nova-3-general").transcribe(mediaFiles.tone());

    expect(requests).toHaveLength(4);
    for (const request of requests) {
      expect(request.query.getAll("mip_opt_out")).toEqual(["true"]);
    }
    expect(requests[0]!.query.get("language")).toBe("de");
    expect(requests[3]!.query.get("model")).toBe("nova-3-general");
    expect(requests[2]!.headers["content-type"]).toBe("application/octet-stream");
  });

  test("rate limits, timeouts and outages are transient; a rejection is plain and names only the status; nothing is logged", async () => {
    const provider = new DeepgramProvider("nova-3");
    for (const status of [408, 429, 500, 504]) {
      respond = () => ({ status, body: { err_msg: `busy ${SECRET}` } });
      const error = await failure(provider.transcribe(mediaFiles.tone()));
      expect(error, String(status)).toBeInstanceOf(TransientError);
      expect(error.message).toBe(`Deepgram is unavailable right now (${status})`);
    }
    for (const status of [400, 401, 402, 403]) {
      respond = () => ({ status, body: { err_code: "Bad Request", err_msg: `Could not process ${SECRET}` } });
      const error = await failure(provider.transcribe(mediaFiles.tone()));
      expect(error, String(status)).not.toBeInstanceOf(TransientError);
      expect(error.message).toBe(`Deepgram rejected the request (${status})`);
      expect(String(error.stack)).not.toContain(SECRET);
    }
    respond = () => ({ body: { metadata: {}, results: { channels: [] } } });
    expect((await failure(provider.transcribe(mediaFiles.tone()))).message).toBe("Deepgram returned something that is not a transcript");

    respond = () => ({ body: listened() });
    expect(await captured(() => provider.transcribe(mediaFiles.tone()))).toEqual([]);

    await new Promise((resolve) => server.close(resolve));
    const lost = await failure(provider.transcribe(mediaFiles.tone()));
    expect(lost).toBeInstanceOf(TransientError);
    expect(lost.message).toMatch(/^Could not reach Deepgram \(\w+\)$/);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  test("paragraph counts that do not match the words are placed by time instead, or left out", async () => {
    const answer = listened();
    const alternative = answer.results.channels[0]!.alternatives[0]!;
    alternative.paragraphs.paragraphs[0]!.num_words = 8; // off by one
    respond = () => ({ body: answer });
    expect((await new DeepgramProvider("nova-3").transcribe(mediaFiles.tone())).paragraph_starts).toEqual([0, 9]);

    alternative.paragraphs.paragraphs[1]!.start = 99; // no word starts there either
    expect((await new DeepgramProvider("nova-3").transcribe(mediaFiles.tone())).paragraph_starts).toEqual([0]);
  });

  test("the key and the address come only from the app's own settings", () => {
    process.env.DEEPGRAM_API_URL = "http://shell.example";
    process.env.DEEPGRAM_HOST = "shell.example";
    delete process.env.SECOND_SELF_DEEPGRAM_BASE_URL;
    expect((new DeepgramProvider("nova-3") as unknown as { baseUrl: string }).baseUrl).toBe("https://api.deepgram.com");
    process.env.DEEPGRAM_API_KEY = "";
    expect(() => new DeepgramProvider("nova-3")).toThrow("DEEPGRAM_API_KEY is not set");
  });
});

// --- choosing one ------------------------------------------------------------------

describe("which speech service is used", () => {
  test("outside tests the default follows the keys: AssemblyAI, then Deepgram, then OpenAI whisper-1", () => {
    process.env.NODE_ENV = "development";
    resetConfig();
    process.env.OPENAI_API_KEY = "openai-key";
    expect(ai.configuration().speech_to_text).toEqual({ provider: "assemblyai", model: "assemblyai-stt-3-7" });
    expect(ai.for("speech_to_text")).toBeInstanceOf(AssemblyAiProvider);

    process.env.ASSEMBLYAI_API_KEY = ""; // empty counts as unset
    expect(ai.configuration().speech_to_text).toEqual({ provider: "deepgram", model: "nova-3" });
    expect(ai.for("speech_to_text")).toBeInstanceOf(DeepgramProvider);

    delete process.env.DEEPGRAM_API_KEY;
    expect(ai.configuration().speech_to_text).toEqual({ provider: "openai", model: "whisper-1" });
    delete process.env.OPENAI_API_KEY;
    expect(ai.configuration().speech_to_text).toBeNull();
  });

  test("AI_SPEECH_TO_TEXT still overrides, and each service is only for speech", () => {
    process.env.AI_SPEECH_TO_TEXT = "deepgram:nova-3";
    expect(ai.for("speech_to_text")).toBeInstanceOf(DeepgramProvider);
    process.env.AI_SPEECH_TO_TEXT = "openai:whisper-1";
    process.env.OPENAI_API_KEY = "openai-key";
    expect(ai.for("speech_to_text").provider).toBe("openai");
    expect((ai.for("speech_to_text") as { wholeFiles?: boolean }).wholeFiles).toBeFalsy(); // whisper-1 keeps chunking

    delete process.env.ASSEMBLYAI_API_KEY;
    process.env.AI_SPEECH_TO_TEXT = "assemblyai:assemblyai-stt-3-7";
    expect(() => ai.for("speech_to_text")).toThrow("ASSEMBLYAI_API_KEY is not set");

    process.env.AI_LLM = "assemblyai:assemblyai-stt-3-7";
    process.env.AI_EMBEDDING = "deepgram:nova-3";
    expect(() => ai.for("llm")).toThrow(/AssemblyAI is used only for speech-to-text/);
    expect(() => ai.for("embedding")).toThrow(/Deepgram is used only for speech-to-text/);
  });

  test("their prices are on file", () => {
    expect(ai.cost("assemblyai-stt-3-7", { audio_seconds: 3600 })).toBe(0.21);
    expect(ai.cost("universal-2", { audio_seconds: 3600 })).toBe(0.15);
    expect(ai.cost("nova-3", { audio_seconds: 60 })).toBe(0.0043);
  });
});
