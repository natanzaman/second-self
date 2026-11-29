import { openAsBlob } from "node:fs";
import { cost } from "../prices";
import { AiError, NotConfigured, type Transcription } from "../types";
import { requestJson } from "./http";
import { paragraphSegments, paragraphStarts, round, spokenWord } from "./speech";

// Deepgram's pre-recorded speech-to-text: one synchronous request with the
// audio as its body, over the REST API with fetch. Docs read 2026-11-29:
//   https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded.md
//   https://developers.deepgram.com/docs/pre-recorded-audio.md (2 GB per file; 10 minutes of processing at most)
//   https://developers.deepgram.com/docs/smart-format.md, /docs/paragraphs.md, /docs/confidence.md
//   https://developers.deepgram.com/trust-security/your-data.md
//
// Every request carries mip_opt_out=true. Deepgram's docs: by default request
// audio and transcripts are "Retained to improve our models"; with the opt-out
// they are kept "only for the duration needed to process the request". It is a
// per-request parameter, so it is part of the one URL this provider builds, set
// last and from nothing a caller can change. Deepgram stores no transcript, so
// there is nothing to delete afterwards.

const BASE_URL = "https://api.deepgram.com";
const VENDOR = "Deepgram";
/** Deepgram stops a request that has processed for 10 minutes (504); this leaves room for the upload too. */
const TIMEOUT_MS = 20 * 60_000;

/** The Deepgram key, or undefined when unset or empty. */
export function deepgramKey(): string | undefined {
  return process.env.DEEPGRAM_API_KEY || undefined;
}

interface DgWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
}

interface DgResponse {
  metadata?: { duration?: number; [key: string]: unknown };
  results?: {
    channels?: {
      detected_language?: string;
      alternatives?: { transcript?: string; words?: DgWord[]; paragraphs?: { paragraphs?: { num_words?: number; start?: number }[] } }[];
    }[];
  };
}

/** The request's query: the caller chooses only the model and the language; the opt-out is always on. */
export function listenQuery(model: string, language: string): URLSearchParams {
  const query = new URLSearchParams({ model, language, smart_format: "true", punctuate: "true", paragraphs: "true" });
  query.set("mip_opt_out", "true");
  return query;
}

export class DeepgramProvider {
  readonly provider = "deepgram";
  readonly wholeFiles = true;
  private apiKey: string;
  private baseUrl: string;

  /** The key and address are this app's own settings; nothing else in the environment is read. */
  constructor(readonly model: string) {
    const key = deepgramKey();
    if (!key) throw new NotConfigured("DEEPGRAM_API_KEY is not set");
    this.apiKey = key;
    this.baseUrl = (process.env.SECOND_SELF_DEEPGRAM_BASE_URL || BASE_URL).replace(/\/+$/, "");
  }

  async transcribe(file: string, options: { language?: string; contentType?: string } = {}): Promise<Transcription> {
    const language = options.language ?? "en";
    const response = (await requestJson(
      VENDOR,
      `${this.baseUrl}/v1/listen?${listenQuery(this.model, language)}`,
      {
        method: "POST",
        headers: { authorization: `Token ${this.apiKey}`, "content-type": options.contentType ?? "application/octet-stream" },
        body: await openAsBlob(file),
      },
      TIMEOUT_MS,
    )) as DgResponse;

    const channel = response?.results?.channels?.[0];
    const alternative = channel?.alternatives?.[0];
    if (!alternative) throw new AiError(`${VENDOR} returned something that is not a transcript`);

    const ms = (seconds: number | undefined) => (typeof seconds === "number" ? seconds * 1000 : undefined);
    const words = (alternative.words ?? [])
      .map((word) => spokenWord(word.punctuated_word ?? word.word, ms(word.start), ms(word.end), word.confidence))
      .filter((word) => word !== null);
    const starts = paragraphStarts(
      words.map((word) => word.start_ms),
      (alternative.paragraphs?.paragraphs ?? []).map((paragraph) => ({ words: paragraph.num_words ?? 0, start_ms: Math.round(ms(paragraph.start) ?? Number.NaN) })),
    );
    const seconds = typeof response.metadata?.duration === "number" ? round(response.metadata.duration, 3) : null;

    return {
      text: (alternative.transcript ?? words.map((word) => word.text).join(" ")).trim(),
      words,
      paragraph_starts: starts,
      segments: paragraphSegments(words, starts),
      language: channel?.detected_language ?? language,
      duration_ms: seconds === null ? null : Math.round(seconds * 1000),
      provider: this.provider,
      model: this.model,
      usage: { audio_seconds: seconds ?? 0 },
      cost_usd: cost(this.model, { audio_seconds: seconds ?? 0 }),
      raw: response,
    };
  }
}
