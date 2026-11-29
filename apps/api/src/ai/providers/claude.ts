import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { cost } from "../prices";
import { AiError, Refused, TransientError, type Accounting, type Completion, type Reading } from "../types";
import { READING_SCHEMA } from "../schemas";

// Claude through the official Anthropic SDK: reads handwriting and returns
// structured JSON. Claude has no speech-to-text or embedding endpoint, so
// those capabilities come from another provider.

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

/**
 * The Claude key: SECOND_SELF_ANTHROPIC_API_KEY first, then ANTHROPIC_API_KEY.
 * A shell that runs Claude Code reads ANTHROPIC_API_KEY for itself, so the
 * app's own name keeps the two from colliding. An empty value counts as unset.
 */
export function claudeKey(): string | undefined {
  return process.env.SECOND_SELF_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || undefined;
}

export class ClaudeProvider {
  readonly provider = "claude";
  private client: Anthropic;

  constructor(readonly model: string) {
    this.client = new Anthropic({ apiKey: claudeKey() ?? null });
  }

  async readHandwriting(file: string, options: { instructions: string; contentType?: string }): Promise<Reading> {
    const message = await this.request(options.instructions, READING_SCHEMA, [
      {
        type: "image",
        source: { type: "base64", media_type: (options.contentType ?? "image/jpeg") as ImageMediaType, data: readFileSync(file).toString("base64") },
      },
      { type: "text", text: "Transcribe this page." },
    ]);
    const data = this.parse(message) as { text?: string; uncertain?: { text: string; reason: string }[] };
    return { text: data.text ?? "", uncertain: data.uncertain ?? [], ...this.accounting(message) };
  }

  async json(request: { instructions: string; input: string; schema: object; name?: string }): Promise<Completion> {
    const message = await this.request(request.instructions, request.schema, request.input);
    return { data: this.parse(message), ...this.accounting(message) };
  }

  // A refused request retries on a substitute model server-side rather than
  // leaving a journal entry unprocessed.
  private async request(instructions: string, schema: object, content: string | Anthropic.Beta.Messages.BetaContentBlockParam[]) {
    try {
      return await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16_000,
        system: instructions,
        messages: [{ role: "user", content }],
        output_config: { format: { type: "json_schema", schema: schema as Record<string, unknown> } },
        fallbacks: "default",
        betas: [FALLBACK_BETA],
      });
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError || error instanceof Anthropic.APIConnectionError) {
        throw new TransientError(`Claude is unavailable right now (${error.constructor.name})`);
      }
      if (error instanceof Anthropic.APIError) {
        const status = error.status ?? 0;
        if (status >= 500) throw new TransientError(`Claude is unavailable right now (${status})`);
        throw new AiError(`Claude rejected the request (${status}): ${error.message.slice(0, 300)}`);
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
    const usage = { input_tokens: message.usage.input_tokens, output_tokens: message.usage.output_tokens };
    // The model that actually answered, which differs from the one asked for after a fallback.
    const served = String(message.model);
    return { provider: this.provider, model: served, usage, cost_usd: cost(served, usage) };
  }
}
