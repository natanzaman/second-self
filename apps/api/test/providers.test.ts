import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AiError, NotConfigured, Refused, TransientError, ai } from "../src/ai";
import { MOMENTS_SCHEMA } from "../src/ai/schemas";
import { resetConfig } from "../src/config";
import { S3Storage } from "../src/storage/s3";
import { mediaFiles } from "./support/media-files";

// The provider adapters against a local stand-in for each API. This checks what
// we send and how we read what comes back; it does not prove the real services
// accept it. (OpenAI was also run live; Claude could not be, with no key here.)

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: any;
}

let server: Server;
let requests: Recorded[];
let respond: (request: Recorded) => { status?: number; body: unknown };
const saved = { ...process.env };

beforeEach(async () => {
  requests = [];
  server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk) => chunks.push(chunk));
    incoming.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      let body: unknown = raw;
      try {
        body = JSON.parse(raw);
      } catch {
        // multipart
      }
      const recorded = { method: incoming.method!, url: incoming.url!, headers: incoming.headers, body };
      requests.push(recorded);
      const { status = 200, body: reply } = respond(recorded);
      // Tell the SDKs not to retry, so a failure is reported at once.
      outgoing.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.ANTHROPIC_BASE_URL = base;
  process.env.OPENAI_API_KEY = "test-key";
  process.env.OPENAI_BASE_URL = `${base}/v1`;
});

afterEach(async () => {
  process.env = { ...saved };
  resetConfig();
  await new Promise((resolve) => server.close(resolve));
});

const claudeMessage = (text: string, extra: Record<string, unknown> = {}) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1000, output_tokens: 500 },
  ...extra,
});

describe("configuration", () => {
  test("each capability is set as provider:model, or switched off", () => {
    process.env.AI_LLM = "claude:claude-sonnet-5-5";
    process.env.AI_SPEECH_TO_TEXT = "openai:whisper-1";
    process.env.AI_EMBEDDING = "none";
    expect(ai.configuration()).toEqual({
      speech_to_text: { provider: "openai", model: "whisper-1" },
      vision: null, // nothing is assumed in tests
      llm: { provider: "claude", model: "claude-sonnet-5-5" },
      embedding: null,
    });
    expect(ai.available("embedding")).toBe(false);
    expect(() => ai.for("embedding")).toThrow(NotConfigured);
    expect(() => ai.for("vision")).toThrow("No handwriting model is configured. Set AI_VISION or add an API key.");
  });

  test("outside tests, defaults follow from whichever keys are present", () => {
    process.env.NODE_ENV = "development";
    resetConfig();
    expect(ai.configuration()).toEqual({
      speech_to_text: { provider: "openai", model: "whisper-1" },
      vision: { provider: "claude", model: "claude-opus-5-5" },
      llm: { provider: "claude", model: "claude-opus-5-5" },
      embedding: { provider: "openai", model: "text-embedding-3-small" },
    });

    delete process.env.ANTHROPIC_API_KEY;
    expect(ai.configuration().vision).toEqual({ provider: "openai", model: "gpt-5.5" });
    delete process.env.OPENAI_API_KEY;
    expect(ai.configuration()).toEqual({ speech_to_text: null, vision: null, llm: null, embedding: null });
  });

  test("Claude cannot be asked for speech or embeddings, and an unknown provider is refused", () => {
    process.env.AI_SPEECH_TO_TEXT = "claude:claude-opus-5-5";
    process.env.AI_EMBEDDING = "mystery:model";
    expect(() => ai.for("speech_to_text")).toThrow(/Claude has no speech-to-text endpoint/);
    expect(() => ai.for("embedding")).toThrow(/Unknown AI provider "mystery"/);
  });

  test("costs come from the price table, and an unlisted model has none", () => {
    expect(ai.cost("claude-opus-5-5", { input_tokens: 1000, output_tokens: 500 })).toBe(0.014);
    expect(ai.cost("whisper-1", { audio_seconds: 60 })).toBe(0.006);
    expect(ai.cost("some-new-model", { input_tokens: 10 })).toBeNull();
  });
});

describe("Claude", () => {
  beforeEach(() => {
    process.env.AI_LLM = "claude:claude-opus-5-5";
    process.env.AI_VISION = "claude:claude-opus-5-5";
  });

  test("asks for schema-shaped JSON with the refusal fallback switched on, and records what it cost", async () => {
    respond = () => ({ body: claudeMessage(JSON.stringify({ moments: [{ first_sentence: 1, last_sentence: 2, label: "a walk" }] })) });
    const result = await ai.for("llm").json({ instructions: "Split into moments.", input: "1. One.\n2. Two.", schema: MOMENTS_SCHEMA });

    expect(result.data).toEqual({ moments: [{ first_sentence: 1, last_sentence: 2, label: "a walk" }] });
    expect([result.provider, result.model, result.usage, result.cost_usd]).toEqual(["claude", "claude-opus-5-5", { input_tokens: 1000, output_tokens: 500 }, 0.014]);

    const [request] = requests;
    expect([request!.method, request!.url.split("?")[0]]).toEqual(["POST", "/v1/messages"]);
    // How the key travels is the SDK's business; that it is ours is what matters.
    expect([request!.headers["x-api-key"], request!.headers.authorization].join(" ")).toContain("test-key");
    expect(request!.headers["anthropic-beta"]).toMatch("server-side-fallback-2026-07-01");
    expect(request!.body).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      system: "Split into moments.",
      messages: [{ role: "user", content: "1. One.\n2. Two." }],
      output_config: { format: { type: "json_schema", schema: MOMENTS_SCHEMA } },
      fallbacks: "default",
    });
    expect(request!.body.thinking).toBeUndefined();
    expect(request!.body.temperature).toBeUndefined();
  });

  test("sends a page as a base64 image and reads the text and the unsure words", async () => {
    respond = () => ({ body: claudeMessage(JSON.stringify({ text: "Met Aviv.", uncertain: [{ text: "Aviv", reason: "smudged" }] })) });
    const reading = await ai.for("vision").readHandwriting(mediaFiles.page(), { instructions: "Transcribe.", contentType: "image/png" });

    expect([reading.text, reading.uncertain]).toEqual(["Met Aviv.", [{ text: "Aviv", reason: "smudged" }]]);
    const [image, text] = requests[0]!.body.messages[0].content;
    expect([image.type, image.source.type, image.source.media_type, text]).toEqual(["image", "base64", "image/png", { type: "text", text: "Transcribe this page." }]);
    expect(Buffer.from(image.source.data, "base64").subarray(1, 4).toString()).toBe("PNG");
  });

  test("a fallback model's answer is used, and billed to the model that gave it", async () => {
    respond = () => ({ body: claudeMessage('{"moments":[]}', { model: "claude-sonnet-5-5" }) });
    const result = await ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA });
    expect([result.model, result.cost_usd]).toEqual(["claude-sonnet-5-5", 0.007]);
  });

  test("a refusal, a cut-off answer and broken JSON are each a plain failure, not something to retry", async () => {
    const ask = () => ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA });

    respond = () => ({ body: claudeMessage("", { stop_reason: "refusal", content: [] }) });
    await expect(ask()).rejects.toThrow(Refused);
    respond = () => ({ body: claudeMessage('{"moments":[', { stop_reason: "max_tokens" }) });
    await expect(ask()).rejects.toThrow("Claude ran out of room before finishing");
    respond = () => ({ body: claudeMessage("not json") });
    await expect(ask()).rejects.toThrow("Claude returned something that is not valid JSON");
    respond = () => ({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad schema" } } });
    await expect(ask()).rejects.toThrow(/Claude rejected the request \(400\)/);
    await expect(ask()).rejects.not.toThrow(TransientError);
  });

  test("rate limits and outages are transient, so the job retries", async () => {
    const ask = () => ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA });
    for (const status of [429, 500, 529]) {
      respond = () => ({ status, body: { type: "error", error: { type: "overloaded_error", message: "busy" } } });
      await expect(ask(), String(status)).rejects.toThrow(TransientError);
    }
    await new Promise((resolve) => server.close(resolve));
    await expect(ask()).rejects.toThrow(TransientError); // cannot connect at all
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
});

describe("OpenAI", () => {
  test("whisper returns word and segment times, which become confidence-rated segments", async () => {
    process.env.AI_SPEECH_TO_TEXT = "openai:whisper-1";
    respond = () => ({
      body: {
        text: " I called my sister. She is moving.",
        language: "english",
        duration: 4.2,
        segments: [
          { text: " I called my sister.", start: 0, end: 1.8, avg_logprob: -0.1, no_speech_prob: 0.01 },
          { text: " She is moving.", start: 2.0, end: 4.2, avg_logprob: -1.2, no_speech_prob: 0.7 },
        ],
        words: [
          { word: "I", start: 0, end: 0.2 }, { word: "called", start: 0.2, end: 0.6 }, { word: "my", start: 0.6, end: 0.8 }, { word: "sister", start: 0.8, end: 1.8 },
          { word: "She", start: 2.0, end: 2.4 }, { word: "is", start: 2.4, end: 2.6 }, { word: "moving", start: 2.6, end: 4.2 },
        ],
      },
    });

    const result = await ai.for("speech_to_text").transcribe(mediaFiles.tone());
    expect(result.text).toBe("I called my sister. She is moving.");
    expect(result.segments.map((s) => [s.text, s.start_ms, s.end_ms, s.confidence, s.no_speech_prob, s.words!.length])).toEqual([
      ["I called my sister.", 0, 1800, 0.905, 0.01, 4],
      ["She is moving.", 2000, 4200, 0.301, 0.7, 3],
    ]);
    expect([result.language, result.duration_ms, result.usage, result.cost_usd]).toEqual(["english", 4200, { audio_seconds: 4.2 }, 0.00042]);
    expect(result.raw).not.toHaveProperty("text"); // the transcript itself is stored once, not twice

    const [request] = requests;
    expect([request!.method, request!.url]).toEqual(["POST", "/v1/audio/transcriptions"]);
    expect(request!.headers.authorization).toBe("Bearer test-key");
    for (const field of ['name="model"\r\n\r\nwhisper-1', 'name="response_format"\r\n\r\nverbose_json', 'name="timestamp_granularities[]"\r\n\r\nword', 'name="timestamp_granularities[]"\r\n\r\nsegment']) {
      expect(request!.body).toContain(field);
    }
  });

  test("embeddings come back in the order they were asked for", async () => {
    process.env.AI_EMBEDDING = "openai:text-embedding-3-small";
    respond = (request) => ({
      body: {
        data: (request.body.input as string[]).map((_text, index) => ({ index, embedding: [index, 1] })).reverse(),
        usage: { total_tokens: 7 },
      },
    });
    const texts = Array.from({ length: 100 }, (_, i) => `moment ${i}`);
    const result = await ai.for("embedding").embed(texts);

    expect(requests).toHaveLength(2); // batched
    expect(result.vectors).toHaveLength(100);
    expect([result.vectors[0], result.vectors[95], result.vectors[96]]).toEqual([[0, 1], [95, 1], [0, 1]]);
    expect([result.usage, result.model]).toEqual([{ input_tokens: 14 }, "text-embedding-3-small"]);
  });

  test("structured JSON, a refusal and an outage", async () => {
    process.env.AI_LLM = "openai:gpt-5.5";
    const ask = () => ai.for("llm").json({ instructions: "Split.", input: "1. One.", schema: MOMENTS_SCHEMA });
    const completion = (message: object, finish = "stop") => ({ model: "gpt-5.5-2026-04-23", choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 12, completion_tokens: 4 } });

    respond = () => ({ body: completion({ content: '{"moments":[]}' }) });
    const result = await ask();
    expect([result.data, result.model, result.usage, result.cost_usd]).toEqual([{ moments: [] }, "gpt-5.5-2026-04-23", { input_tokens: 12, output_tokens: 4 }, 0.00018]);
    expect(requests[0]!.body.response_format).toEqual({ type: "json_schema", json_schema: { name: "result", strict: true, schema: MOMENTS_SCHEMA } });
    // A pass can name the shape it is asking for.
    await ai.for("llm").json({ instructions: "Split.", input: "1. One.", schema: MOMENTS_SCHEMA, name: "done match" });
    expect(requests[1]!.body.response_format.json_schema.name).toBe("done_match");
    expect(requests[0]!.body.messages).toEqual([{ role: "system", content: "Split." }, { role: "user", content: "1. One." }]);

    respond = () => ({ body: completion({ content: null, refusal: "I can't help with that." }) });
    await expect(ask()).rejects.toThrow(Refused);
    respond = () => ({ body: completion({ content: '{"mom' }, "length") });
    await expect(ask()).rejects.toThrow(AiError);
    respond = () => ({ status: 503, body: { error: { message: "down" } } });
    await expect(ask()).rejects.toThrow(TransientError);
    respond = () => ({ status: 400, body: { error: { message: "Invalid schema for response_format" } } });
    await expect(ask()).rejects.toThrow(/OpenAI rejected the request \(400\): .*Invalid schema/);
  });
});

describe("S3-compatible storage", () => {
  const s3 = () =>
    new S3Storage({ driver: "s3", root: "", bucket: "journal-media", endpoint: "https://s3.example.test", region: "auto", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", forcePathStyle: true });

  test("an upload target is a presigned PUT straight to the bucket", async () => {
    const target = await s3().uploadTarget({ key: "abc123def456", content_type: "audio/mp4", byte_size: 10, checksum: "1B2M2Y8AsgTpgAmY7PhCfg==" });
    const url = new URL(target.url);
    expect([url.origin, url.pathname]).toEqual(["https://s3.example.test", "/journal-media/abc123def456"]);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(target.headers).toEqual({ "Content-Type": "audio/mp4", "Content-MD5": "1B2M2Y8AsgTpgAmY7PhCfg==" });
  });

  test("a media link is a presigned GET that expires in five minutes and names the file", async () => {
    const link = await s3().link("abc123def456", { filename: "walk and talk.m4a", contentType: "audio/mp4", disposition: "attachment", baseUrl: "" });
    const url = new URL(link);
    expect(url.pathname).toBe("/journal-media/abc123def456");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.searchParams.get("response-content-type")).toBe("audio/mp4");
    expect(url.searchParams.get("response-content-disposition")).toBe(`attachment; filename="walk and talk.m4a"; filename*=UTF-8''walk%20and%20talk.m4a`);
  });
});
