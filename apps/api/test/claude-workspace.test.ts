import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AiError, NotConfigured, TransientError, ai } from "../src/ai";
import { MOMENTS_SCHEMA } from "../src/ai/schemas";
import { resetConfig } from "../src/config";
import { mediaFiles } from "./support/media-files";

// SECOND_SELF_ANTHROPIC_WORKSPACE_ID against a local stand-in for Anthropic's
// API: a key that can act on every workspace must name one on each request.

let server: Server;
let requests: { url: string; headers: IncomingMessage["headers"] }[];
let respond: () => { status?: number; body: unknown };
const saved = { ...process.env };
const SHELL_CLAUDE_KEYS = [
  "SECOND_SELF_ANTHROPIC_API_KEY", "SECOND_SELF_ANTHROPIC_BASE_URL", "SECOND_SELF_ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_LOG", "ANTHROPIC_PROFILE", "ANTHROPIC_WORKSPACE_ID",
];

const claudeMessage = (text: string) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5 },
});

const NOT_SCOPED = {
  type: "error",
  error: {
    type: "invalid_request_error",
    message:
      "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.",
  },
};

beforeEach(async () => {
  requests = [];
  respond = () => ({ body: claudeMessage('{"moments":[]}') });
  server = createServer((incoming, outgoing) => {
    incoming.resume();
    incoming.on("end", () => {
      requests.push({ url: incoming.url!, headers: incoming.headers });
      const { status = 200, body } = respond();
      outgoing.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  for (const key of SHELL_CLAUDE_KEYS) delete process.env[key];
  process.env.SECOND_SELF_ANTHROPIC_API_KEY = "test-key";
  process.env.SECOND_SELF_ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.AI_LLM = "claude:claude-opus-5-5";
  process.env.AI_VISION = "claude:claude-opus-5-5";
});

afterEach(async () => {
  process.env = { ...saved };
  resetConfig();
  await new Promise((resolve) => server.close(resolve));
});

const askLanguage = () => ai.for("llm").json({ instructions: "x", input: "y", schema: MOMENTS_SCHEMA });
const askVision = () => {
  respond = () => ({ body: claudeMessage(JSON.stringify({ text: "Met Aviv.", uncertain: [] })) });
  return ai.for("vision").readHandwriting(mediaFiles.page(), { instructions: "Transcribe.", contentType: "image/png" });
};
const sentWorkspace = () => requests.map((request) => request.headers["anthropic-workspace-id"]);

describe("Claude workspace", () => {
  test("SECOND_SELF_ANTHROPIC_WORKSPACE_ID is sent as anthropic-workspace-id on language and vision calls, trimmed", async () => {
    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "  wrkspc_011CZkZaBF1tNoB5wlCeusgy \n";
    await askLanguage();
    await askVision();
    expect(requests.map((request) => request.url.split("?")[0])).toEqual(["/v1/messages", "/v1/messages"]);
    expect(sentWorkspace()).toEqual(["wrkspc_011CZkZaBF1tNoB5wlCeusgy", "wrkspc_011CZkZaBF1tNoB5wlCeusgy"]);
  });

  test("other id formats are accepted as they are", async () => {
    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "default";
    await askLanguage();
    expect(sentWorkspace()).toEqual(["default"]);
  });

  test("unset or blank, no workspace header is sent", async () => {
    await askLanguage();
    await askVision();
    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "";
    await askLanguage();
    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "   ";
    await askLanguage();
    expect(sentWorkspace()).toEqual([undefined, undefined, undefined, undefined]);
  });

  test("a shell's ANTHROPIC_WORKSPACE_ID or custom workspace header does not apply", async () => {
    process.env.ANTHROPIC_WORKSPACE_ID = "wrkspc_from_the_shell";
    process.env.ANTHROPIC_CUSTOM_HEADERS = "Anthropic-Workspace-Id: wrkspc_custom_header\nanthropic-workspace-id: wrkspc_custom_lower";
    await askLanguage();
    await askVision();
    expect(sentWorkspace()).toEqual([undefined, undefined]);

    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "wrkspc_the_app";
    await askLanguage();
    expect(sentWorkspace()[2]).toBe("wrkspc_the_app");
    expect(JSON.stringify(requests.map((request) => request.headers))).not.toMatch(/from_the_shell|custom_header|custom_lower/);
  });

  test("the app's workspace and key survive shell header lines in any order and letter case", async () => {
    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "wrkspc_the_app";
    for (const lines of [
      "anthropic-workspace-id: a\nAnthropic-Workspace-Id: b",
      "anthropic-workspace-id: a\nANTHROPIC-WORKSPACE-ID: b",
      "x-api-key: shell-key\nX-API-KEY: shell-key-2",
    ]) {
      requests = [];
      process.env.ANTHROPIC_CUSTOM_HEADERS = lines;
      await askLanguage();
      expect(requests[0]!.headers["anthropic-workspace-id"], lines).toBe("wrkspc_the_app");
      expect(requests[0]!.headers["x-api-key"], lines).toBe("test-key");
    }
  });

  test("a value that cannot be a header is a configuration error naming the variable, and nothing is sent", async () => {
    for (const bad of ["wrkspc one", "wrkspc_\u0001", "wrkspc_é", "w".repeat(201), "wrkspc\tx"]) {
      process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = bad;
      expect(() => ai.for("llm"), JSON.stringify(bad)).toThrow(NotConfigured);
      expect(() => ai.for("vision"), JSON.stringify(bad)).toThrow(/SECOND_SELF_ANTHROPIC_WORKSPACE_ID/);
    }
    expect(requests).toEqual([]);
    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "w".repeat(200);
    await askLanguage();
    expect(requests).toHaveLength(1);
  });

  test("Anthropic's answer that the key is not scoped to a workspace says plainly what to do", async () => {
    respond = () => ({ status: 400, body: NOT_SCOPED });
    const error = await askLanguage().then(() => new Error("expected a failure"), (caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(AiError);
    expect(error).not.toBeInstanceOf(TransientError);
    expect(error.message).toMatch(/SECOND_SELF_ANTHROPIC_WORKSPACE_ID/);
    expect(error.message).toMatch(/workspace/i);
    expect(error.message).not.toContain("test-key");
    expect(requests).toHaveLength(1); // the stand-in sends no x-should-retry here: a 400 is never retried

    // A workspace id Anthropic refuses is a different problem: say so, in our own words.
    process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID = "wrkspc_unknown";
    respond = () => ({
      status: 400,
      body: { type: "error", error: { type: "invalid_request_error", message: "The anthropic-workspace-id header must be a valid workspace ID." } },
    });
    const refused = await askLanguage().then(() => new Error("expected a failure"), (caught: unknown) => caught as Error);
    expect(refused).toBeInstanceOf(AiError);
    expect(refused.message).not.toMatch(/Set SECOND_SELF_ANTHROPIC_WORKSPACE_ID/);
    expect(refused.message).toMatch(/must be a valid workspace id that this key may use/);
    delete process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID;

    // Any other 400 keeps the usual wording.
    respond = () => ({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad schema" } } });
    const other = await askLanguage().then(() => new Error("expected a failure"), (caught: unknown) => caught as Error);
    expect(other.message).toBe("Claude rejected the request (400, invalid_request_error)");
    expect(other.message).not.toMatch(/SECOND_SELF_ANTHROPIC_WORKSPACE_ID/);
  });
});
