import { cost } from "../prices";
import { AiError, NotConfigured, TransientError, type EmbeddingPurpose, type Embeddings } from "../types";
import { envKeyFrom } from "./http";

// Gemini, for embeddings only, over its REST API (no SDK needed for one call).
// Docs checked 2026-11-28: https://ai.google.dev/gemini-api/docs/embeddings
//
// The model name this provider reports, and so the name stored with every
// vector, carries the vector size ("gemini-embedding-2@1536"): connect and
// search compare that name to decide which vectors can be compared, and vectors
// of one model at two sizes cannot.

const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
export const GEMINI_DIMENSIONS = 1536;
const MIN_DIMENSIONS = 128;
const MAX_DIMENSIONS = 3072;
/** batchEmbedContents refuses more than 100 requests ("at most 100 requests can be in one batch"). */
const BATCH = 100;
const TIMEOUT_MS = 60_000;

/**
 * Search's cut-off: cosine distances above this are noise. Calibrated live on
 * 2026-11-28 with 20 made-up journal moments and 10 queries (6 with one clear
 * match, 4 with none), query and document prefixes on:
 *   gemini-embedding-2@1536   matching 0.209-0.298 (median 0.244), the rest 0.339-0.498 (median 0.439)
 *   gemini-embedding-2@768    matching 0.201-0.288, the rest 0.322-0.487
 *   gemini-embedding-001@1536 matching 0.271-0.346, the rest 0.384-0.528
 * Each value sits in that model's gap, nearer the noise so looser paraphrases
 * still count. (text-embedding-3-small on the same set: matching 0.401-0.640,
 * the rest 0.702-1.031.) A model not listed gets gemini-embedding-2's value.
 */
const GEMINI_MAX_DISTANCE: Record<string, number> = { "gemini-embedding-2": 0.32, "gemini-embedding-001": 0.37 };

/** "gemini-embedding-2" -> "gemini-embedding-2@1536"; a size already given is kept. */
export function geminiModelName(model: string): string {
  if (!model || /@\d+$/.test(model)) return model;
  return `${model}@${GEMINI_DIMENSIONS}`;
}

/**
 * The Gemini key: SECOND_SELF_GEMINI_API_KEY first, then GEMINI_API_KEY. The
 * owner's shell is shared with other projects, so the app's own name keeps
 * their keys apart. Spaces are trimmed; empty or only spaces counts as unset.
 */
export function geminiKey(): string | undefined {
  return envKeyFrom("SECOND_SELF_GEMINI_API_KEY", "GEMINI_API_KEY")?.key;
}

interface BatchResponse {
  embeddings?: { values?: number[] }[];
  usageMetadata?: { promptTokenCount?: number };
}

export class GeminiProvider {
  readonly provider = "gemini";
  readonly model: string;
  readonly maxDistance: number;
  private apiModel: string;
  private dimensions: number;
  private apiKey: string;
  private baseUrl: string;

  constructor(model: string) {
    const apiKey = geminiKey();
    if (!apiKey) throw new NotConfigured("SECOND_SELF_GEMINI_API_KEY (or GEMINI_API_KEY) is not set");
    this.apiKey = apiKey;
    // Google's API, unless the app's own SECOND_SELF_GEMINI_BASE_URL says otherwise (the tests' stand-in).
    this.baseUrl = (process.env.SECOND_SELF_GEMINI_BASE_URL || BASE_URL).replace(/\/+$/, "");

    this.model = geminiModelName(model);
    const match = /^([\w.-]+)@(\d+)$/.exec(this.model);
    const dimensions = Number(match?.[2]);
    if (!match || dimensions < MIN_DIMENSIONS || dimensions > MAX_DIMENSIONS) {
      throw new NotConfigured(`"${model}" is not a Gemini embedding model and size this app can use (sizes ${MIN_DIMENSIONS} to ${MAX_DIMENSIONS})`);
    }
    this.apiModel = match[1]!;
    this.dimensions = dimensions;
    this.maxDistance = GEMINI_MAX_DISTANCE[this.apiModel] ?? GEMINI_MAX_DISTANCE["gemini-embedding-2"]!;
  }

  /** Vectors come back unit length whatever the model, so cosine distance compares like with like. */
  async embed(texts: string[], options: { purpose?: EmbeddingPurpose } = {}): Promise<Embeddings> {
    const purpose = options.purpose ?? "document";
    const vectors: number[][] = [];
    let tokens: number | null = 0;
    for (let start = 0; start < texts.length; start += BATCH) {
      const batch = texts.slice(start, start + BATCH);
      const response = await this.batch(batch, purpose);
      const rows = response.embeddings ?? [];
      if (rows.length !== batch.length) throw new AiError(`Gemini returned ${rows.length} embeddings for ${batch.length} texts`);
      for (const row of rows) {
        const values = row.values ?? [];
        if (values.length !== this.dimensions) throw new AiError(`Gemini returned a ${values.length}-dimension vector; expected ${this.dimensions}`);
        if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) throw new AiError("Gemini returned a vector with a value that is not a number");
        if (values.every((value) => value === 0)) throw new AiError("Gemini returned an all-zero vector");
        vectors.push(normalise(values));
      }
      // gemini-embedding-001 reports no token count; record none rather than zero.
      const counted = response.usageMetadata?.promptTokenCount;
      tokens = tokens === null || typeof counted !== "number" ? null : tokens + counted;
    }
    if (tokens === null) return { vectors, provider: this.provider, model: this.model, usage: {}, cost_usd: null };
    return { vectors, provider: this.provider, model: this.model, usage: { input_tokens: tokens }, cost_usd: cost(this.apiModel, { input_tokens: tokens }) };
  }

  private batch(texts: string[], purpose: EmbeddingPurpose): Promise<BatchResponse> {
    const model = `models/${this.apiModel}`;
    // gemini-embedding-001 takes a task type, and (checked live 2026-11-28)
    // ignores embedContentConfig, so it gets the older top-level fields. Later
    // models take the task as a prefix on the text; the docs say they do not
    // support the task type field.
    const requests =
      this.apiModel === "gemini-embedding-001"
        ? texts.map((text) => ({ model, content: { parts: [{ text }] }, outputDimensionality: this.dimensions, taskType: purpose === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT" }))
        : texts.map((text) => ({ model, content: { parts: [{ text: prefixed(text, purpose) }] }, embedContentConfig: { outputDimensionality: this.dimensions } }));
    return this.post(`${model}:batchEmbedContents`, { requests });
  }

  // Errors name the status only: Gemini's error messages can quote the request,
  // and the request is journal text.
  private async post(path: string, body: object): Promise<BatchResponse> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new TransientError(`Could not reach Gemini (${error instanceof Error ? error.name : "unknown error"})`);
    }

    // A timeout or a dropped connection can also strike while the body arrives.
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new TransientError(`Lost the connection to Gemini (${error instanceof Error ? error.name : "unknown error"})`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (response.status === 408 || response.status === 429 || response.status >= 500) throw new TransientError(`Gemini is unavailable right now (${response.status})`);
    if (!response.ok) {
      const status = (parsed as { error?: { status?: unknown } } | null)?.error?.status;
      const code = typeof status === "string" && /^[A-Z_]+$/.test(status) ? ` ${status}` : "";
      throw new AiError(`Gemini rejected the request (${response.status}${code})`);
    }
    if (!parsed || typeof parsed !== "object") throw new AiError("Gemini returned something that is not an embedding response");
    return parsed as BatchResponse;
  }
}

/** The text formats the docs give for asymmetric search with gemini-embedding-2. */
function prefixed(text: string, purpose: EmbeddingPurpose): string {
  return purpose === "query" ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}

function normalise(values: number[]): number[] {
  const length = Math.hypot(...values);
  return values.map((value) => value / length);
}
