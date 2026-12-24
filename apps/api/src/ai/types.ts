
// What the pipeline can ask a model for, and how a provider answers.

export class AiError extends Error {
  /** What the request cost, when the model answered (and was paid) but the answer could not be used. */
  accounting?: Accounting;
}
/** No provider is configured for this capability. */
export class NotConfigured extends AiError {}
/** Rate limit, timeout, 5xx: worth retrying. */
export class TransientError extends AiError {}
/** The model declined the request. */
export class Refused extends AiError {}
/** A vendor refused the request with this HTTP status. */
export class VendorRejected extends AiError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * The longest one speech request may take, upload and waiting included. It
 * stays well inside the normalize job's expiry (see expireInSeconds in
 * src/pipeline/queue.ts), so a job is never handed to a second worker while the
 * first is still transcribing.
 */
export const SPEECH_BUDGET_MS = 90 * 60_000;

/** Runs `read` on an answer already paid for; if it cannot be used, the error says what it cost. */
export function paidFor<T>(accounting: Accounting, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof AiError) error.accounting = accounting;
    throw error;
  }
}

/** A vendor's own name for an error, when it is a plain code. Its message is never repeated: it can quote the journal. */
export function errorCode(...codes: unknown[]): string {
  const code = codes.find((value) => typeof value === "string" && /^[\w.-]{1,64}$/.test(value));
  return code ? `, ${String(code)}` : "";
}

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
  /** 0 to 1, when the provider rates each word. */
  confidence?: number;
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
  /**
   * Every word of the whole recording in order, with its punctuation, when the
   * provider reports them (the dedicated speech services). Joined with spaces
   * they read as the text.
   */
  words?: SpokenWord[];
  /** Where paragraphs begin, as indexes into `words` (the first is 0), when the provider finds them. */
  paragraph_starts?: number[];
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
  /** True when one request takes a whole recording, however long, so the app need not cut it into chunks. */
  readonly wholeFiles?: boolean;
  transcribe(file: string, options?: TranscribeOptions): Promise<Transcription>;
}

export interface TranscribeOptions {
  /** A language to use as it is; without one, the provider detects it. */
  language?: string;
  contentType?: string;
  /** Aborted when the job holding this work has been given up on: stop uploading and polling. */
  signal?: AbortSignal;
  /** Where a provider that leaves transcripts at the vendor records them, so they are resumed or deleted later. */
  ledger?: TranscriptLedger;
}

/** Transcripts that exist at a vendor until the app deletes them, for one recording. */
export interface TranscriptLedger {
  /** A transcript submitted earlier for this recording that a retry can pick up, if any. */
  pending(provider: string): Promise<string | null>;
  /** A transcript now exists at the vendor. */
  submitted(provider: string, id: string): Promise<void>;
  /** The vendor confirmed it deleted the transcript (or has no such transcript). */
  deleted(provider: string, id: string): Promise<void>;
  /** The delete failed; the clean-up job tries again. `status` is an HTTP status or an error's name. */
  undeleted(provider: string, id: string, status: string): Promise<void>;
}

export interface Vision extends Named {
  readHandwriting(file: string, options: { instructions: string; contentType?: string }): Promise<Reading>;
}

export interface JsonRequest {
  instructions: string;
  input: string;
  schema: object;
  /** Which shape is being asked for ("extraction", "resolution"...); providers may pass it along. */
  name?: string;
  /**
   * More calls with the same instructions and schema follow within minutes, so
   * a provider that can keep the instructions between calls should. Leave it
   * out for a one-off call: keeping them costs more than sending them once.
   */
  reuse?: boolean;
}

export interface Llm extends Named {
  json(request: JsonRequest): Promise<Completion>;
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
