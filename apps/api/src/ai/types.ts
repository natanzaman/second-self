
// What the pipeline can ask a model for, and how a provider answers.

export class AiError extends Error {}
/** No provider is configured for this capability. */
export class NotConfigured extends AiError {}
/** Rate limit, timeout, 5xx: worth retrying. */
export class TransientError extends AiError {}
/** The model declined the request. */
export class Refused extends AiError {}

export interface Accounting {
  provider: string;
  model: string;
  usage: Record<string, number>;
  cost_usd: number | null;
}

export interface SpokenWord {
  text: string;
  start_ms: number;
  end_ms: number;
}

export interface SpeechSegment {
  text: string;
  start_ms?: number;
  end_ms?: number;
  /** 0 to 1. */
  confidence?: number;
  no_speech_prob?: number;
  words?: SpokenWord[];
}

export interface Transcription extends Accounting {
  text: string;
  segments: SpeechSegment[];
  language: string | null;
  duration_ms: number | null;
  /** The provider's own response, kept in the pipeline run. */
  raw: unknown;
}

export interface Reading extends Accounting {
  text: string;
  uncertain: { text: string; reason: string }[];
}

export interface Completion extends Accounting {
  data: Record<string, unknown>;
}

export interface Embeddings extends Accounting {
  vectors: number[][];
}

interface Named {
  provider: string;
  model: string;
}

export interface SpeechToText extends Named {
  transcribe(file: string, options?: { language?: string; contentType?: string }): Promise<Transcription>;
}

export interface Vision extends Named {
  readHandwriting(file: string, options: { instructions: string; contentType?: string }): Promise<Reading>;
}

export interface Llm extends Named {
  /** `name` says which shape is being asked for ("extraction", "resolution"...); providers may pass it along. */
  json(request: { instructions: string; input: string; schema: object; name?: string }): Promise<Completion>;
}

/** What a text is embedded for: stored for finding later, or a search. Some providers embed the two differently. */
export type EmbeddingPurpose = "document" | "query";

export interface Embedder extends Named {
  /** The cosine distance beyond which a search match is noise. It differs from model to model. */
  readonly maxDistance: number;
  embed(texts: string[], options?: { purpose?: EmbeddingPurpose }): Promise<Embeddings>;
}

export interface Adapters {
  speech_to_text: SpeechToText;
  vision: Vision;
  llm: Llm;
  embedding: Embedder;
}
