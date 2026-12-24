import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { cost } from "../prices";
import { AiError, NotConfigured, Refused, TransientError, errorCode, paidFor, type Accounting, type Completion, type JsonRequest, type Reading } from "../types";
import { READING_SCHEMA } from "../schemas";
import { envKeyFrom } from "./http";

// Claude through the official Anthropic SDK: reads handwriting and returns
// structured JSON. Claude has no speech-to-text or embedding endpoint, so
// those capabilities come from another provider.

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

/**
 * The Claude key: SECOND_SELF_ANTHROPIC_API_KEY first, then ANTHROPIC_API_KEY.
 * A shell that runs Claude Code reads ANTHROPIC_API_KEY for itself, so the
 * app's own name keeps the two from colliding. Spaces are trimmed; empty or
 * only spaces counts as unset.
 */
export function claudeKey(): string | undefined {
  return envKeyFrom("SECOND_SELF_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY")?.key;
}

/** Anthropic's API, unless the app's own SECOND_SELF_ANTHROPIC_BASE_URL says otherwise (the tests' stand-in). */
export function claudeBaseUrl(): string {
  return process.env.SECOND_SELF_ANTHROPIC_BASE_URL || "https://api.anthropic.com";
}

/**
 * The workspace that a key able to act on every workspace must name on each
 * request (SECOND_SELF_ANTHROPIC_WORKSPACE_ID), or undefined when unset or blank.
 * Only values that cannot travel as a header are refused; the id format is Anthropic's.
 */
export function claudeWorkspace(): string | undefined {
  const workspace = process.env.SECOND_SELF_ANTHROPIC_WORKSPACE_ID?.trim();
  if (!workspace) return undefined;
  if (!/^[\x21-\x7e]{1,200}$/.test(workspace)) {
    throw new NotConfigured("SECOND_SELF_ANTHROPIC_WORKSPACE_ID is not a usable workspace id: it must be at most 200 visible ASCII characters, with no spaces.");
  }
  return workspace;
}

const silent = { error() {}, warn() {}, info() {}, debug() {} };

export class ClaudeProvider {
  readonly provider = "claude";
  private client: Anthropic;
  private workspace: string | undefined;

  /**
   * Everything the client needs is given here, so nothing from a surrounding
   * Claude Code shell takes effect: not its base URL, auth token, profile or
   * custom headers, and no SDK logging or tracing (request bodies are journal text).
   */
  constructor(readonly model: string) {
    const key = claudeKey();
    if (!key) throw new NotConfigured("No Claude key is set. Set SECOND_SELF_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY).");
    const workspace = claudeWorkspace();
    // The SDK merges ANTHROPIC_CUSTOM_HEADERS in ahead of the headers it is given.
    // Given as a list, ours are applied after it, in order: every name found there
    // is removed, then the key and the workspace are set. Only the app's own
    // setting names a workspace.
    const headers: [string, string | null][] = [];
    for (const line of (process.env.ANTHROPIC_CUSTOM_HEADERS ?? "").split("\n")) {
      const name = line.slice(0, Math.max(line.indexOf(":"), 0)).trim();
      if (name) headers.push([name, null]);
    }
    headers.push(["X-Api-Key", key]);
    if (workspace) headers.push(["anthropic-workspace-id", workspace]);
    this.workspace = workspace;
    this.client = new Anthropic({
      apiKey: key, // a key given in code means the SDK reads no other credential, token or profile
      baseURL: claudeBaseUrl(),
      defaultHeaders: headers,
      logLevel: "off",
      logger: silent,
      openTelemetry: false,
    });
  }

  async readHandwriting(file: string, options: { instructions: string; contentType?: string }): Promise<Reading> {
    const message = await this.request(options.instructions, READING_SCHEMA, [
      {
        type: "image",
        source: { type: "base64", media_type: (options.contentType ?? "image/jpeg") as ImageMediaType, data: readFileSync(file).toString("base64") },
      },
      { type: "text", text: "Transcribe this page." },
    ]);
    const accounting = this.accounting(message);
    const data = paidFor(accounting, () => this.parse(message)) as { text?: string; uncertain?: { text: string; reason: string }[] };
    return { text: data.text ?? "", uncertain: data.uncertain ?? [], ...accounting };
  }

  async json(request: JsonRequest): Promise<Completion> {
    // Marked for reuse, the instructions are cached for five minutes: the first
    // call pays a quarter more for them, each later one a tenth or less.
    const system: string | Anthropic.Beta.Messages.BetaTextBlockParam[] = request.reuse
      ? [{ type: "text", text: request.instructions, cache_control: { type: "ephemeral" } }]
      : request.instructions;
    const message = await this.request(system, request.schema, request.input);
    const accounting = this.accounting(message);
    return { data: paidFor(accounting, () => this.parse(message)), ...accounting };
  }

  // A refused request retries on a substitute model server-side rather than
  // leaving a journal entry unprocessed.
  private async request(system: string | Anthropic.Beta.Messages.BetaTextBlockParam[], schema: object, content: string | Anthropic.Beta.Messages.BetaContentBlockParam[]) {
    try {
      return await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16_000,
        system,
        messages: [{ role: "user", content }],
        output_config: { format: { type: "json_schema", schema: schema as Record<string, unknown> } },
        fallbacks: "default",
        betas: [FALLBACK_BETA],
      });
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError || error instanceof Anthropic.APIConnectionError) {
        throw new TransientError(`Claude is unavailable right now (${error.constructor.name})`);
      }
      // A key made for every workspace must name one on each request.
      if (error instanceof Anthropic.BadRequestError && error.type === "invalid_request_error" && error.apiMessage?.includes("anthropic-workspace-id")) {
        if (!this.workspace && error.apiMessage.includes("not scoped to a workspace")) {
          throw new AiError(
            "Claude rejected the request (400): the API key works for every workspace, so a workspace must be named. Set SECOND_SELF_ANTHROPIC_WORKSPACE_ID to the workspace's id, or use a key made inside one workspace.",
          );
        }
        if (this.workspace) {
          throw new AiError(`Claude refused the workspace named by SECOND_SELF_ANTHROPIC_WORKSPACE_ID (400${errorCode(error.type)}). It must be a valid workspace id that this key may use.`);
        }
      }
      if (error instanceof Anthropic.APIError) {
        const status = error.status ?? 0;
        if (status >= 500) throw new TransientError(`Claude is unavailable right now (${status})`);
        throw new AiError(`Claude rejected the request (${status}${errorCode(error.type)})`);
      }
      throw error;
    }
  }

  private parse(message: Anthropic.Beta.Messages.BetaMessage): Record<string, unknown> {
    if (message.stop_reason === "refusal") throw new Refused("Claude declined to process this entry");
    if (message.stop_reason === "max_tokens") throw new AiError("Claude ran out of room before finishing");

    const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new AiError("Claude returned something that is not valid JSON");
    }
  }

  private accounting(message: Anthropic.Beta.Messages.BetaMessage): Accounting {
    const { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens } = message.usage;
    const usage: Record<string, number> = { input_tokens, output_tokens };
    // input_tokens leaves out what was written to or read from the cache, so
    // those are recorded beside it: the whole input is the three together.
    if (cache_creation_input_tokens) usage.cache_creation_input_tokens = cache_creation_input_tokens;
    if (cache_read_input_tokens) usage.cache_read_input_tokens = cache_read_input_tokens;
    // The model that actually answered, which differs from the one asked for after a fallback.
    // The usage above is that model's too, cache included.
    const served = String(message.model);
    return { provider: this.provider, model: served, usage, cost_usd: cost(served, usage) };
  }
}
