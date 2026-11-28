import { cost } from "../prices";
import { AiError, NotConfigured, TransientError, type EmbeddingPurpose, type Embeddings } from "../types";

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

/** "gemini-embedding-2" -> "gemini-embedding-2@1536"; a size already given is kept. */
export function geminiModelName(model: string): string {
  if (!model || /@\d+$/.test(model)) return model;
  return `${model}@${GEMINI_DIMENSIONS}`;
}

interface BatchResponse {
  embeddings?: { values?: number[] }[];
  usageMetadata?: { promptTokenCount?: number };
}

export class GeminiProvider {
  readonly provider = "gemini";
  readonly model: string;
  private apiModel: string;
  private dimensions: number;
  private apiKey: string;
  private baseUrl: string;

  constructor(model: string) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new NotConfigured("GEMINI_API_KEY is not set");
    this.apiKey = apiKey;
    this.baseUrl = (process.env.GEMINI_BASE_URL || BASE_URL).replace(/\/+$/, "");

    this.model = geminiModelName(model);
    const match = /^([\w.-]+)@(\d+)$/.exec(this.model);
    const dimensions = Number(match?.[2]);
    if (!match || dimensions < MIN_DIMENSIONS || dimensions > MAX_DIMENSIONS) {
      throw new NotConfigured(`"${model}" is not a Gemini embedding model and size this app can use (sizes ${MIN_DIMENSIONS} to ${MAX_DIMENSIONS})`);
    }
    this.apiModel = match[1]!;
    this.dimensions = dimensions;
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

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    if (response.status === 429 || response.status >= 500) throw new TransientError(`Gemini is unavailable right now (${response.status})`);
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
  return length > 0 ? values.map((value) => value / length) : values;
}
