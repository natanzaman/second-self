import OpenAI from "openai";
import { createReadStream, readFileSync } from "node:fs";
import { cost } from "../prices";
import { AiError, NotConfigured, Refused, TransientError, errorCode, paidFor, type Accounting, type Completion, type Embeddings, type Reading, type SpeechSegment, type Transcription } from "../types";
import { READING_SCHEMA } from "../schemas";
import { envKeyFrom } from "./http";

// OpenAI: speech-to-text and embeddings, and optionally handwriting and
// structured JSON when no Claude key is present.

const EMBEDDING_BATCH = 96;
const BASE_URL = "https://api.openai.com/v1";

/**
 * The OpenAI key: SECOND_SELF_OPENAI_API_KEY first, then OPENAI_API_KEY. The
 * owner's shell is shared with other projects, so the app's own name keeps
 * their keys apart. Spaces are trimmed; empty or only spaces counts as unset.
 */
export function openAiKey(): string | undefined {
  return envKeyFrom("SECOND_SELF_OPENAI_API_KEY", "OPENAI_API_KEY")?.key;
}

const silent = { error() {}, warn() {}, info() {}, debug() {} };

interface VerboseTranscription {
  text?: string;
  language?: string;
  duration?: number;
  segments?: { text: string; start: number; end: number; avg_logprob?: number; no_speech_prob?: number }[];
  words?: { word: string; start: number; end: number }[];
}

export class OpenAiProvider {
  readonly provider = "openai";
  /** Search's cut-off for text-embedding-3-small, kept as it was tuned. */
  readonly maxDistance = 0.75;
  private client: OpenAI;

  /**
   * Everything the client would otherwise take from the shell is given here, so
   * no other OPENAI_* setting there takes effect: not its base URL, admin key,
   * organization, project, custom headers or log level (request bodies are
   * journal text). The key goes only to OpenAI's API.
   */
  constructor(readonly model: string) {
    const apiKey = openAiKey();
    if (!apiKey) throw new NotConfigured("SECOND_SELF_OPENAI_API_KEY (or OPENAI_API_KEY) is not set");
    // The SDK merges OPENAI_CUSTOM_HEADERS in ahead of the headers it is given;
    // given as a list, ours are applied after it, in order: every name found
    // there is removed, then the key is set again.
    const headers: [string, string | null][] = [];
    for (const line of (process.env.OPENAI_CUSTOM_HEADERS ?? "").split("\n")) {
      const name = line.slice(0, Math.max(line.indexOf(":"), 0)).trim();
      if (name) headers.push([name, null]);
    }
    headers.push(["Authorization", `Bearer ${apiKey}`]);
    this.client = new OpenAI({
      apiKey,
      // Only the app's own SECOND_SELF_OPENAI_BASE_URL (the tests' stand-in) changes where it goes.
      baseURL: process.env.SECOND_SELF_OPENAI_BASE_URL || BASE_URL,
      adminAPIKey: null,
      organization: null,
      project: null,
      defaultHeaders: headers,
      logLevel: "off",
      logger: silent,
      timeout: 10 * 60 * 1000,
    });
  }

  /**
   * Returns text plus timed segments. whisper-1 reports a time for every word
   * and a confidence per segment; other transcription models return text only.
   */
  async transcribe(file: string, options: { language?: string; signal?: AbortSignal } = {}): Promise<Transcription> {
    const timed = this.model.startsWith("whisper");
    const body = (await this.call(() =>
      this.client.audio.transcriptions.create(
        {
          file: createReadStream(file),
          model: this.model,
          language: options.language,
          ...(timed
            ? { response_format: "verbose_json" as const, timestamp_granularities: ["word", "segment"] as ("word" | "segment")[] }
            : { response_format: "json" as const }),
        },
        // A stopped job stops its request too.
        { signal: options.signal },
      ),
    )) as VerboseTranscription;

    const ms = (seconds: number) => Math.round(seconds * 1000);
    const words = (body.words ?? []).map((word) => ({ text: word.word.trim(), start_ms: ms(word.start), end_ms: ms(word.end) }));
    let segments: SpeechSegment[] = (body.segments ?? []).map((segment) => {
      const from = ms(segment.start);
      const to = ms(segment.end);
      return {
        words: words.filter((word) => word.start_ms >= from - 20 && word.start_ms < to),
        text: segment.text.trim(),
        start_ms: from,
        end_ms: to,
        confidence: segment.avg_logprob === undefined ? undefined : round(Math.exp(segment.avg_logprob), 3),
        no_speech_prob: segment.no_speech_prob === undefined ? undefined : round(segment.no_speech_prob, 3),
      };
    });
    const text = (body.text ?? "").trim();
    if (segments.length === 0 && text) segments = [{ text }];
    const seconds = body.duration ?? 0;

    const { text: _text, words: _words, ...raw } = body;
    return {
      text,
      segments,
      language: body.language ?? null,
      duration_ms: body.duration === undefined ? null : ms(body.duration),
      provider: this.provider,
      model: this.model,
      usage: { audio_seconds: round(seconds, 2) },
      cost_usd: cost(this.model, { audio_seconds: seconds }),
      raw,
    };
  }

  async readHandwriting(file: string, options: { instructions: string; contentType?: string }): Promise<Reading> {
    const url = `data:${options.contentType ?? "image/jpeg"};base64,${readFileSync(file).toString("base64")}`;
    const response = await this.chat(options.instructions, [
      { type: "image_url", image_url: { url, detail: "high" } },
      { type: "text", text: "Transcribe this page." },
    ], READING_SCHEMA, "page_reading");
    const accounting = this.accounting(response);
    const data = paidFor(accounting, () => this.parse(response)) as { text?: string; uncertain?: { text: string; reason: string }[] };
    return { text: data.text ?? "", uncertain: data.uncertain ?? [], ...accounting };
  }

  async json(request: { instructions: string; input: string; schema: object; name?: string }): Promise<Completion> {
    const response = await this.chat(request.instructions, request.input, request.schema, request.name?.replace(/[^a-zA-Z0-9_-]/g, "_") || "result");
    const accounting = this.accounting(response);
    return { data: paidFor(accounting, () => this.parse(response)), ...accounting };
  }

  async embed(texts: string[]): Promise<Embeddings> {
    const vectors: number[][] = [];
    let tokens = 0;
    for (let start = 0; start < texts.length; start += EMBEDDING_BATCH) {
      const response = await this.call(() => this.client.embeddings.create({ model: this.model, input: texts.slice(start, start + EMBEDDING_BATCH) }));
      for (const row of [...response.data].sort((a, b) => a.index - b.index)) vectors.push(row.embedding);
      tokens += response.usage?.total_tokens ?? 0;
    }
    return { vectors, provider: this.provider, model: this.model, usage: { input_tokens: tokens }, cost_usd: cost(this.model, { input_tokens: tokens }) };
  }

  private chat(instructions: string, content: string | OpenAI.Chat.Completions.ChatCompletionContentPart[], schema: object, name: string) {
    return this.call(() =>
      this.client.chat.completions.create({
        model: this.model,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content },
        ],
        response_format: { type: "json_schema", json_schema: { name, strict: true, schema: schema as Record<string, unknown> } },
      }),
    );
  }

  private parse(response: OpenAI.Chat.Completions.ChatCompletion): Record<string, unknown> {
    const choice = response.choices[0];
    if (choice?.message.refusal) throw new Refused("The model declined to process this entry");
    if (choice?.finish_reason === "length") throw new AiError("The model ran out of room before finishing");
    try {
      return JSON.parse(choice?.message.content ?? "") as Record<string, unknown>;
    } catch {
      throw new AiError("The model returned something that is not valid JSON");
    }
  }

  private accounting(response: OpenAI.Chat.Completions.ChatCompletion): Accounting {
    const usage = { input_tokens: response.usage?.prompt_tokens ?? 0, output_tokens: response.usage?.completion_tokens ?? 0 };
    return { provider: this.provider, model: response.model || this.model, usage, cost_usd: cost(this.model, usage) };
  }

  private async call<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (error instanceof OpenAI.APIUserAbortError) throw new TransientError("OpenAI stopped: the job was stopped");
      if (error instanceof OpenAI.APIConnectionError) throw new TransientError(`Could not reach OpenAI (${error.constructor.name})`);
      if (error instanceof OpenAI.APIError) {
        const status = error.status ?? 0;
        if (status === 429 || status >= 500) throw new TransientError(`OpenAI is unavailable right now (${status})`);
        throw new AiError(`OpenAI rejected the request (${status}${errorCode(error.code, error.type)})`);
      }
      throw error;
    }
  }
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
