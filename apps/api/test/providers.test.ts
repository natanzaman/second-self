import { withMeter, type Meter } from "../src/ai/metering";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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
/** `cut` sends the status and half the body, then drops the connection. */
let respond: (request: Recorded) => { status?: number; body: unknown; cut?: boolean };
const saved = { ...process.env };
const SHELL_CLAUDE_KEYS = [
  "SECOND_SELF_ANTHROPIC_API_KEY", "SECOND_SELF_ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_LOG", "ANTHROPIC_PROFILE", "SECOND_SELF_ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_WORKSPACE_ID",
];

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
      const { status = 200, body: reply, cut = false } = respond(recorded);
      const text = JSON.stringify(reply);
      if (cut) {
        outgoing.writeHead(status, { "content-type": "application/json", "content-length": String(text.length) });
        outgoing.write(text.slice(0, Math.floor(text.length / 2)), () => incoming.socket.destroy());
        return;
      }
      // Tell the SDKs not to retry, so a failure is reported at once.
      outgoing.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" }).end(text);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The owner's shell may hold the app's own Claude settings, or a Claude Code
  // shell's; none of them may decide what these tests see.
  for (const key of SHELL_CLAUDE_KEYS) delete process.env[key];
  // A speech key in the shell would change the default speech model.
  for (const key of ["SECOND_SELF_ASSEMBLYAI_API_KEY", "SECOND_SELF_DEEPGRAM_API_KEY", "AI_SPEECH_TO_TEXT"]) delete process.env[key];
  process.env.SECOND_SELF_ANTHROPIC_API_KEY = "test-key";
  process.env.SECOND_SELF_ANTHROPIC_BASE_URL = base;
  process.env.SECOND_SELF_OPENAI_API_KEY = "test-key";
  process.env.SECOND_SELF_OPENAI_BASE_URL = `${base}/v1`;
  process.env.SECOND_SELF_GEMINI_API_KEY = "test-key";
  process.env.SECOND_SELF_GEMINI_BASE_URL = `${base}/v1beta`;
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
      embedding: { provider: "gemini", model: "gemini-embedding-2@1536" },
    });

    delete process.env.SECOND_SELF_GEMINI_API_KEY;
    expect(ai.configuration().embedding).toEqual({ provider: "openai", model: "text-embedding-3-small" });
    delete process.env.SECOND_SELF_ANTHROPIC_API_KEY;
    expect(ai.configuration().vision).toEqual({ provider: "openai", model: "gpt-5.5" });
    delete process.env.SECOND_SELF_OPENAI_API_KEY;
    expect(ai.configuration()).toEqual({ speech_to_text: null, vision: null, llm: null, embedding: null });
  });

  test("each key is read from its SECOND_SELF_ name first, then the generic name; an empty SECOND_SELF_ value falls through", () => {
    process.env.NODE_ENV = "development";
    resetConfig();
    const none = { speech_to_text: null, vision: null, llm: null, embedding: null };
    const all = {
      speech_to_text: { provider: "openai", model: "whisper-1" },
      vision: { provider: "claude", model: "claude-opus-5-5" },
      llm: { provider: "claude", model: "claude-opus-5-5" },
      embedding: { provider: "gemini", model: "gemini-embedding-2@1536" },
    };
    const own = ["SECOND_SELF_ANTHROPIC_API_KEY", "SECOND_SELF_OPENAI_API_KEY", "SECOND_SELF_GEMINI_API_KEY"];
    const generic = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"];

    // The app's own names alone (set in beforeEach).
    expect(ai.configuration()).toEqual(all);

    // Neither name: nothing, and the error names the app's own variable.
    for (const key of own) delete process.env[key];
    expect(ai.configuration()).toEqual(none);
    process.env.AI_LLM = "openai:gpt-5.5";
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-2";
    process.env.AI_VISION = "claude:claude-opus-5-5";
    expect(() => ai.for("llm")).toThrow("SECOND_SELF_OPENAI_API_KEY (or OPENAI_API_KEY) is not set");
    expect(() => ai.for("embedding")).toThrow("SECOND_SELF_GEMINI_API_KEY (or GEMINI_API_KEY) is not set");
    expect(() => ai.for("vision")).toThrow("No Claude key is set. Set SECOND_SELF_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY).");
    expect(requests).toEqual([]);
    delete process.env.AI_LLM;
    delete process.env.AI_EMBEDDING;
    delete process.env.AI_VISION;

    // The generic names alone still work, and so does an empty app-specific value beside them.
    for (const key of generic) process.env[key] = "generic-key";
    expect(ai.configuration()).toEqual(all);
    for (const key of own) process.env[key] = "";
    expect(ai.configuration()).toEqual(all);
  });

  test("a key of only spaces counts as unset and falls through to the generic name; keys are trimmed", () => {
    const own = ["SECOND_SELF_ANTHROPIC_API_KEY", "SECOND_SELF_OPENAI_API_KEY", "SECOND_SELF_GEMINI_API_KEY"];
    const generic = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"];
    process.env.AI_LLM = "openai:gpt-5.5";
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-2";
    process.env.AI_VISION = "claude:claude-opus-5-5";
    const keys = () => [
      (ai.for("llm") as unknown as { client: { apiKey: string } }).client.apiKey,
      (ai.for("embedding") as unknown as { apiKey: string }).apiKey,
      (ai.for("vision") as unknown as { client: { apiKey: string } }).client.apiKey,
    ];

    for (const key of own) process.env[key] = "  own-key \n";
    for (const key of generic) process.env[key] = "generic-key";
    expect(keys()).toEqual(["own-key", "own-key", "own-key"]);

    for (const key of own) process.env[key] = " \t ";
    for (const key of generic) process.env[key] = " generic-key ";
    expect(keys()).toEqual(["generic-key", "generic-key", "generic-key"]);

    // Only spaces under both names: nothing is configured, and nothing is chosen by default.
    for (const key of generic) process.env[key] = "   ";
    expect(() => ai.for("llm")).toThrow("SECOND_SELF_OPENAI_API_KEY (or OPENAI_API_KEY) is not set");
    expect(() => ai.for("embedding")).toThrow("SECOND_SELF_GEMINI_API_KEY (or GEMINI_API_KEY) is not set");
    expect(() => ai.for("vision")).toThrow("No Claude key is set. Set SECOND_SELF_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY).");
    delete process.env.AI_LLM;
    delete process.env.AI_EMBEDDING;
    delete process.env.AI_VISION;
    process.env.NODE_ENV = "development";
    resetConfig();
    expect(ai.configuration()).toEqual({ speech_to_text: null, vision: null, llm: null, embedding: null });
  });

  test("Claude cannot be asked for speech or embeddings, and an unknown provider is refused", () => {
    process.env.AI_SPEECH_TO_TEXT = "claude:claude-opus-5-5";
    process.env.AI_EMBEDDING = "mystery:model";
    expect(() => ai.for("speech_to_text")).toThrow(/Claude has no speech-to-text endpoint/);
    expect(() => ai.for("embedding")).toThrow(/Unknown AI provider "mystery"/);
  });

  test("Gemini is only for embeddings, and its model name always carries the vector size", () => {
    process.env.AI_LLM = "gemini:gemini-embedding-2";
    expect(() => ai.for("llm")).toThrow(/Gemini is used only for embeddings/);

    // The name is what connect and search compare, so it must say the size.
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-001";
    expect(ai.configuration().embedding).toEqual({ provider: "gemini", model: "gemini-embedding-001@1536" });
    expect(ai.for("embedding").model).toBe("gemini-embedding-001@1536");
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-2@768";
    expect(ai.configuration().embedding).toEqual({ provider: "gemini", model: "gemini-embedding-2@768" });
    expect(ai.for("embedding").model).toBe("gemini-embedding-2@768");
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-2@5000";
    expect(() => ai.for("embedding")).toThrow(NotConfigured);

    delete process.env.SECOND_SELF_GEMINI_API_KEY;
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-2";
    expect(() => ai.for("embedding")).toThrow("SECOND_SELF_GEMINI_API_KEY (or GEMINI_API_KEY) is not set");
  });

  test("every Claude model on file has a price for each kind of token, so none of its spend is hidden from the budget", () => {
    const million = (model: string) => ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"].map((unit) => ai.cost(model, { [unit]: 1_000_000 }));
    expect(million("claude-opus-5-6")).toEqual([4, 20, 5, 0.2]);
    expect(million("claude-opus-5-5")).toEqual([4, 20, 5, 0.2]);
    expect(million("claude-sonnet-5-6")).toEqual([2, 10, 2.5, 0.1]);
    expect(million("claude-sonnet-5-5")).toEqual([2, 10, 2.5, 0.1]);
    expect(million("claude-haiku-5-5")).toEqual([0.1, 0.5, 0.125, 0.01]);
    // These answer when one of the above declines.
    expect(million("claude-opus-5")).toEqual([5, 25, 6.25, 0.5]);
    expect(million("claude-opus-4-8")).toEqual([5, 25, 6.25, 0.5]);
    expect(million("claude-sonnet-5")).toEqual([2, 10, 2.5, 0.2]);
  });

  test("costs come from the price table, and an unlisted model has none", () => {
    expect(ai.cost("claude-opus-5-5", { input_tokens: 1000, output_tokens: 500 })).toBe(0.014);
    expect(ai.cost("whisper-1", { audio_seconds: 60 })).toBe(0.006);
    expect(ai.cost("gemini-embedding-2", { input_tokens: 1_000_000 })).toBe(0.2);
    expect(ai.cost("some-new-model", { input_tokens: 10 })).toBeNull();
  });
});

describe("Claude", () => {
  beforeEach(() => {
    process.env.AI_LLM = "claude:claude-opus-5-5";
    process.env.AI_VISION = "claude:claude-opus-5-5";
  });

  test("the key is read from SECOND_SELF_ANTHROPIC_API_KEY first, then ANTHROPIC_API_KEY; empty counts as unset", async () => {
    respond = () => ({ body: claudeMessage(JSON.stringify({ moments: [] })) });
    const ask = async () => {
      requests = [];
      await ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA });
      return [requests[0]!.headers["x-api-key"], requests[0]!.headers.authorization].join(" ");
    };

    process.env.SECOND_SELF_ANTHROPIC_API_KEY = "app-specific-key";
    process.env.ANTHROPIC_API_KEY = "shell-key";
    expect(await ask()).toContain("app-specific-key");
    expect(await ask()).not.toContain("shell-key");

    process.env.SECOND_SELF_ANTHROPIC_API_KEY = "";
    expect(await ask()).toContain("shell-key");
    delete process.env.SECOND_SELF_ANTHROPIC_API_KEY;
    expect(await ask()).toContain("shell-key");

    // Either name makes Claude the default language model and handwriting reader.
    process.env.NODE_ENV = "development";
    resetConfig();
    delete process.env.AI_LLM;
    delete process.env.AI_VISION;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.SECOND_SELF_OPENAI_API_KEY;
    expect(ai.configuration().llm).toBeNull();
    process.env.SECOND_SELF_ANTHROPIC_API_KEY = "app-specific-key";
    expect(ai.configuration().llm).toEqual({ provider: "claude", model: "claude-opus-5-5" });
    expect(ai.configuration().vision).toEqual({ provider: "claude", model: "claude-opus-5-5" });
    process.env.SECOND_SELF_ANTHROPIC_API_KEY = "";
    expect(ai.configuration().llm).toBeNull();
  });

  test("the app's key goes only where the app's settings say: a Claude Code shell's base URL and headers do not apply", async () => {
    respond = () => ({ body: claudeMessage(JSON.stringify({ moments: [] })) });
    const elsewhere: Recorded[] = [];
    const other = createServer((incoming, outgoing) => {
      elsewhere.push({ method: incoming.method!, url: incoming.url!, headers: incoming.headers, body: null });
      outgoing.writeHead(500, { "x-should-retry": "false" }).end("{}");
    });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    try {
      process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
      process.env.ANTHROPIC_CUSTOM_HEADERS = "X-Shell-Header: from-the-shell\nAuthorization: Bearer shell-token";
      process.env.ANTHROPIC_AUTH_TOKEN = "shell-token";
      await ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA });
      expect(elsewhere).toEqual([]);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.headers["x-shell-header"]).toBeUndefined();
      expect(JSON.stringify(requests[0]!.headers)).not.toContain("shell-token");
      expect(requests[0]!.headers["x-api-key"]).toBe("test-key");

      // Without the app's own base URL, it is Anthropic's API, whatever the shell says.
      delete process.env.SECOND_SELF_ANTHROPIC_BASE_URL;
      expect((ai.for("llm") as unknown as { client: { baseURL: string } }).client.baseURL).toBe("https://api.anthropic.com");
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  test("with no key of its own, Claude is not configured, whatever token the shell holds, and no client is built", async () => {
    delete process.env.SECOND_SELF_ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_AUTH_TOKEN = "shell-token";
    expect(() => ai.for("llm")).toThrow(NotConfigured);
    expect(() => ai.for("llm")).toThrow("SECOND_SELF_ANTHROPIC_API_KEY");
    expect(requests).toEqual([]);

    process.env.NODE_ENV = "development";
    resetConfig();
    delete process.env.AI_LLM;
    delete process.env.SECOND_SELF_OPENAI_API_KEY;
    expect(ai.configuration().llm).toBeNull();
  });

  test("ANTHROPIC_LOG=debug does not make the client write what was sent", async () => {
    process.env.ANTHROPIC_LOG = "debug";
    respond = () => ({ body: claudeMessage(JSON.stringify({ moments: [] })) });
    const written: string[] = [];
    const spies = [
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
      ...(["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void written.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ")))),
    ];
    try {
      await ai.for("llm").json({ instructions: "x", input: "private-journal-words", schema: MOMENTS_SCHEMA });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(requests).toHaveLength(1);
    expect(written.filter((line) => line.includes("private-journal-words"))).toEqual([]);
    expect(written.filter((line) => /anthropic/i.test(line))).toEqual([]);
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

  test("the instructions are cached only when the caller says more calls follow", async () => {
    respond = () => ({ body: claudeMessage('{"moments":[]}') });
    const request = { instructions: "Split into moments.", input: "1. One.", schema: MOMENTS_SCHEMA };
    await ai.for("llm").json(request);
    await ai.for("llm").json({ ...request, reuse: false });
    await ai.for("llm").json({ ...request, reuse: true });

    const [plain, off, cached] = requests.map((made) => made.body);
    expect(plain.system).toBe("Split into moments.");
    expect(off).toEqual(plain);
    expect(cached).toEqual({ ...plain, system: [{ type: "text", text: "Split into moments.", cache_control: { type: "ephemeral" } }] });
  });

  test("what was written to and read from the cache is recorded and priced, after a fallback too", async () => {
    const ask = async (model: string, cache: Record<string, number | null>) => {
      respond = () => ({ body: claudeMessage('{"moments":[]}', { model, usage: { input_tokens: 1000, output_tokens: 500, ...cache } }) });
      const { usage, cost_usd } = await ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA, reuse: true });
      return [usage, cost_usd];
    };
    const plain = { input_tokens: 1000, output_tokens: 500 };

    // 1000 at $4, 500 at $20, and 3000 written at $5 or read at $0.20 per million.
    expect(await ask("claude-opus-5-5", { cache_creation_input_tokens: 3000, cache_read_input_tokens: 0 })).toEqual([{ ...plain, cache_creation_input_tokens: 3000 }, 0.029]);
    expect(await ask("claude-opus-5-5", { cache_creation_input_tokens: 0, cache_read_input_tokens: 3000 })).toEqual([{ ...plain, cache_read_input_tokens: 3000 }, 0.0146]);
    // Nothing cached (instructions too short, say): the record keeps its old shape.
    expect(await ask("claude-opus-5-5", { cache_creation_input_tokens: 0, cache_read_input_tokens: 0 })).toEqual([plain, 0.014]);
    expect(await ask("claude-opus-5-5", { cache_creation_input_tokens: null, cache_read_input_tokens: null })).toEqual([plain, 0.014]);
    // A stand-in model writes its own cache, at its own price: $5, $25 and $6.25.
    expect(await ask("claude-opus-5", { cache_creation_input_tokens: 3000, cache_read_input_tokens: 0 })).toEqual([{ ...plain, cache_creation_input_tokens: 3000 }, 0.03625]);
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
    await expect(ask()).rejects.toThrow("Claude rejected the request (400, invalid_request_error)");
    await expect(ask()).rejects.not.toThrow(TransientError);
  });

  test("a refused, cut-off or unreadable answer is still counted at what it cost", async () => {
    const ask = () => ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA });
    respond = () => ({ body: claudeMessage('{"moments":[]}') });
    const price = (await ask()).cost_usd;
    expect(price).toBeGreaterThan(0);

    const meter: Meter = { costs: [] };
    for (const body of [claudeMessage("", { stop_reason: "refusal", content: [] }), claudeMessage("{", { stop_reason: "max_tokens" }), claudeMessage("not json")]) {
      respond = () => ({ body });
      await expect(withMeter(meter, ask)).rejects.toThrow(AiError);
    }
    // A request turned away was never answered, so nothing was billed.
    respond = () => ({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad schema" } } });
    await expect(withMeter(meter, ask)).rejects.toThrow(AiError);
    expect(meter.costs).toEqual([price, price, price]);
  });

  test("a rejection says the status and the kind of error, never the vendor's words", async () => {
    respond = () => ({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "could not read: my secret diary" } } });
    const error = (await ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA }).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toBe("Claude rejected the request (400, invalid_request_error)");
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
    // The status and the kind of error, never the vendor's words: they can quote the journal.
    respond = () => ({ status: 400, body: { error: { message: "could not read: my secret diary", type: "invalid_request_error", code: "invalid_json_schema" } } });
    const rejected = (await ask().catch((caught: unknown) => caught)) as Error;
    expect(rejected.message).toBe("OpenAI rejected the request (400, invalid_json_schema)");

    // An answer that was billed and could not be used is still counted.
    const meter: Meter = { costs: [] };
    for (const body of [completion({ content: null, refusal: "No." }), completion({ content: "{" }, "length"), completion({ content: "not json" })]) {
      respond = () => ({ body });
      await expect(withMeter(meter, ask)).rejects.toThrow(AiError);
    }
    expect(meter.costs).toEqual([0.00018, 0.00018, 0.00018]);
  });

  test("SECOND_SELF_OPENAI_API_KEY wins over OPENAI_API_KEY, which still works alone; no other OPENAI_* setting applies", async () => {
    process.env.AI_EMBEDDING = "openai:text-embedding-3-small";
    respond = () => ({ body: { data: [{ index: 0, embedding: [0, 1] }], usage: { total_tokens: 1 } } });
    const elsewhere: string[] = [];
    const other = createServer((incoming, outgoing) => {
      elsewhere.push(incoming.url!);
      outgoing.writeHead(500, { "x-should-retry": "false" }).end("{}");
    });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const ask = async () => {
      requests = [];
      await ai.for("embedding").embed(["moment"]);
      expect(elsewhere).toEqual([]);
      expect(requests).toHaveLength(1);
      return requests[0]!.headers;
    };
    try {
      process.env.OPENAI_API_KEY = "generic-key";
      process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(other.address() as AddressInfo).port}/v1`;
      process.env.OPENAI_ORG_ID = "org-from-the-shell";
      process.env.OPENAI_PROJECT_ID = "proj-from-the-shell";
      process.env.OPENAI_CUSTOM_HEADERS = "X-Shell-Header: from-the-shell\nAuthorization: Bearer shell-header-token";
      const headers = await ask();
      expect(headers.authorization).toBe("Bearer test-key");
      expect(headers["x-shell-header"]).toBeUndefined();
      expect(headers["openai-organization"]).toBeUndefined();
      expect(headers["openai-project"]).toBeUndefined();
      expect(JSON.stringify(headers)).not.toContain("from-the-shell");
      expect(JSON.stringify(headers)).not.toContain("shell-header-token");

      // An empty app-specific value, or none, falls through to the generic name.
      process.env.SECOND_SELF_OPENAI_API_KEY = "";
      expect((await ask()).authorization).toBe("Bearer generic-key");
      delete process.env.SECOND_SELF_OPENAI_API_KEY;
      expect((await ask()).authorization).toBe("Bearer generic-key");

      // Without the app's own address, it is OpenAI's API, whatever the shell says.
      delete process.env.SECOND_SELF_OPENAI_BASE_URL;
      expect((ai.for("embedding") as unknown as { client: { baseURL: string } }).client.baseURL).toBe("https://api.openai.com/v1");

      delete process.env.OPENAI_API_KEY;
      expect(() => ai.for("embedding")).toThrow(NotConfigured);
      expect(() => ai.for("embedding")).toThrow("SECOND_SELF_OPENAI_API_KEY (or OPENAI_API_KEY) is not set");
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  test("OPENAI_LOG=debug does not make the client write what was sent", async () => {
    process.env.OPENAI_LOG = "debug";
    process.env.AI_EMBEDDING = "openai:text-embedding-3-small";
    respond = () => ({ body: { data: [{ index: 0, embedding: [0, 1] }], usage: { total_tokens: 1 } } });
    const written: string[] = [];
    const spies = [
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
      ...(["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void written.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ")))),
    ];
    try {
      await ai.for("embedding").embed(["private-journal-words"]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(written.join("\n")).not.toContain("private-journal-words");
  });
});

describe("Gemini", () => {
  // Each request gets back a vector of the asked-for size that is not unit
  // length, so the test can see that we normalise it: [3, 4, 0, ...] has length 5.
  // The third value is the number in the text ("moment 7" -> 7), so every vector
  // can be traced back to the text it was made from.
  const embeddings = (request: Recorded, extra: Record<string, unknown> = {}) => ({
    body: {
      embeddings: (request.body.requests as { content: { parts: { text: string }[] }; embedContentConfig: { outputDimensionality: number } }[]).map((one) => {
        const values = new Array<number>(one.embedContentConfig.outputDimensionality).fill(0);
        values[0] = 3;
        values[1] = 4;
        values[2] = Number(/(\d+)\s*$/.exec(one.content.parts[0]!.text)?.[1] ?? 0);
        return { values };
      }),
      usageMetadata: { promptTokenCount: 10 * (request.body.requests as unknown[]).length },
      ...extra,
    },
  });
  const embed = (texts: string[], purpose?: "document" | "query") => ai.for("embedding").embed(texts, purpose ? { purpose } : undefined);

  beforeEach(() => {
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-2";
  });

  test("SECOND_SELF_GEMINI_API_KEY wins over GEMINI_API_KEY, which still works alone; only SECOND_SELF_GEMINI_BASE_URL changes the address", () => {
    const provider = () => ai.for("embedding") as unknown as { baseUrl: string; apiKey: string };
    process.env.GEMINI_BASE_URL = "http://shell.example/v1beta";
    expect(provider().baseUrl).toBe(`${process.env.SECOND_SELF_GEMINI_BASE_URL}`);
    delete process.env.SECOND_SELF_GEMINI_BASE_URL;
    expect(provider().baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");

    process.env.GEMINI_API_KEY = "generic-key";
    expect(provider().apiKey).toBe("test-key");
    process.env.SECOND_SELF_GEMINI_API_KEY = "";
    expect(provider().apiKey).toBe("generic-key");
    delete process.env.SECOND_SELF_GEMINI_API_KEY;
    expect(provider().apiKey).toBe("generic-key");
    delete process.env.GEMINI_API_KEY;
    expect(() => ai.for("embedding")).toThrow(NotConfigured);
    expect(() => ai.for("embedding")).toThrow("SECOND_SELF_GEMINI_API_KEY (or GEMINI_API_KEY) is not set");
  });

  test("documents are sent in batches of at most 100 with the key in a header, and come back in order, unit length and costed", async () => {
    respond = (request) => embeddings(request);
    const texts = Array.from({ length: 250 }, (_, i) => `moment ${i}`);
    const result = await embed(texts, "document");

    expect(requests.map((request) => request.body.requests.length)).toEqual([100, 100, 50]);
    const [request] = requests;
    expect([request!.method, request!.url]).toEqual(["POST", "/v1beta/models/gemini-embedding-2:batchEmbedContents"]); // no key in the URL
    expect(request!.headers["x-goog-api-key"]).toBe("test-key");
    expect(request!.body.requests[1]).toEqual({
      model: "models/gemini-embedding-2",
      content: { parts: [{ text: "title: none | text: moment 1" }] },
      embedContentConfig: { outputDimensionality: 1536 },
    });

    expect(result.vectors).toHaveLength(250);
    expect(result.vectors.every((vector) => vector.length === 1536)).toBe(true);
    for (const vector of [result.vectors[0]!, result.vectors[99]!, result.vectors[249]!]) {
      expect(Math.hypot(...vector)).toBeCloseTo(1, 9);
    }
    expect(result.vectors[0]!.slice(0, 3)).toEqual([0.6, 0.8, 0]);
    // Across all three batches, vector i came from text i.
    expect(result.vectors.map((vector) => Math.round((3 * vector[2]!) / vector[0]!))).toEqual(texts.map((_text, i) => i));
    expect([result.provider, result.model, result.usage, result.cost_usd]).toEqual(["gemini", "gemini-embedding-2@1536", { input_tokens: 2500 }, 0.0005]);
  });

  test("a query is marked as a search query; with no purpose given, text is embedded as a document", async () => {
    respond = (request) => embeddings(request);
    await embed(["where did I sail"], "query");
    await embed(["where did I sail"]);
    expect(requests.map((request) => request.body.requests[0].content.parts[0].text)).toEqual([
      "task: search result | query: where did I sail",
      "title: none | text: where did I sail",
    ]);
    expect(requests[0]!.body.requests[0].embedContentConfig.taskType).toBeUndefined();
  });

  test("gemini-embedding-001 takes the purpose as a task type, in the older top-level fields, and reports no token count", async () => {
    // Checked live 2026-11-28: this model ignores embedContentConfig (it returned
    // 3072 values), honours the top-level fields, sends no usageMetadata, and its
    // reduced vectors are not unit length.
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-001";
    respond = (request) => {
      const requested = request.body.requests as { outputDimensionality: number }[];
      return { body: { embeddings: requested.map((one) => ({ values: [3, 4, ...new Array<number>(one.outputDimensionality - 2).fill(0)] })) } };
    };
    const result = await embed(["a walk by the sea"], "document");
    await embed(["the sea"], "query");

    expect(requests.map((request) => request.url)).toEqual(Array(2).fill("/v1beta/models/gemini-embedding-001:batchEmbedContents"));
    expect(requests.map((request) => request.body.requests[0])).toEqual([
      { model: "models/gemini-embedding-001", content: { parts: [{ text: "a walk by the sea" }] }, outputDimensionality: 1536, taskType: "RETRIEVAL_DOCUMENT" },
      { model: "models/gemini-embedding-001", content: { parts: [{ text: "the sea" }] }, outputDimensionality: 1536, taskType: "RETRIEVAL_QUERY" },
    ]);
    // No token count means no cost on record, rather than a cost of zero.
    expect([result.model, result.usage, result.cost_usd]).toEqual(["gemini-embedding-001@1536", {}, null]);
    expect(result.vectors[0]!.slice(0, 2)).toEqual([0.6, 0.8]);
  });

  test("an answer of the wrong shape is a plain failure", async () => {
    respond = () => ({ body: { embeddings: [{ values: [1, 0] }] } });
    await expect(embed(["one"])).rejects.toThrow("Gemini returned a 2-dimension vector; expected 1536");
    respond = () => ({ body: { embeddings: [] } });
    await expect(embed(["one"])).rejects.toThrow("Gemini returned 0 embeddings for 1 texts");
    respond = () => ({ body: "not json at all" });
    await expect(embed(["one"])).rejects.toThrow(AiError);
    await expect(embed(["one"])).rejects.not.toThrow(TransientError);
  });

  test("an all-zero vector or a value that is not a number is refused, not stored", async () => {
    respond = () => ({ body: { embeddings: [{ values: new Array(1536).fill(0) }] } });
    await expect(embed(["one"])).rejects.toThrow("Gemini returned an all-zero vector");
    for (const bad of [null, "0.5", Number.NaN]) {
      respond = () => ({ body: { embeddings: [{ values: [bad, ...new Array(1535).fill(0.1)] }] } });
      const error = await embed(["one"]).then(() => null, (caught: unknown) => caught);
      expect(error, String(bad)).toBeInstanceOf(AiError);
      expect(error, String(bad)).not.toBeInstanceOf(TransientError);
      expect((error as Error).message).toBe("Gemini returned a vector with a value that is not a number");
    }
  });

  test("a request timeout, or a connection lost while the answer is arriving, is transient", async () => {
    respond = () => ({ status: 408, body: { error: { code: 408, status: "DEADLINE_EXCEEDED" } } });
    await expect(embed(["one"])).rejects.toThrow(TransientError);
    respond = (request) => ({ ...embeddings(request), cut: true });
    await expect(embed(["one"])).rejects.toThrow(TransientError);
  });

  test("each embedding model brings its own relevance cut-off for search", async () => {
    // Calibrated live; see GEMINI_MAX_DISTANCE in the provider.
    expect(ai.for("embedding").maxDistance).toBe(0.32);
    process.env.AI_EMBEDDING = "gemini:gemini-embedding-001";
    expect(ai.for("embedding").maxDistance).toBe(0.37);
    process.env.AI_EMBEDDING = "openai:text-embedding-3-small";
    expect(ai.for("embedding").maxDistance).toBe(0.75); // unchanged
  });

  test("rate limits, outages and lost connections are transient; a rejection is not, and never repeats the journal text", async () => {
    const secret = "I told nobody about the letter";
    for (const status of [429, 500, 503]) {
      respond = () => ({ status, body: { error: { code: status, message: "busy", status: "UNAVAILABLE" } } });
      await expect(embed([secret]), String(status)).rejects.toThrow(TransientError);
    }

    respond = () => ({ status: 400, body: { error: { code: 400, message: `Invalid value at 'requests[0]' (${secret})`, status: "INVALID_ARGUMENT" } } });
    const failure = (texts: string[]) => embed(texts).then(() => new Error("expected a failure"), (caught: unknown) => caught as Error);
    const error = await failure([secret]);
    expect(error).toBeInstanceOf(AiError);
    expect(error).not.toBeInstanceOf(TransientError);
    expect(error.message).toBe("Gemini rejected the request (400 INVALID_ARGUMENT)");
    expect(String(error.stack)).not.toContain(secret);

    await new Promise((resolve) => server.close(resolve));
    const lost = await failure([secret]);
    expect(lost).toBeInstanceOf(TransientError);
    expect(lost.message).not.toContain(secret);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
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
