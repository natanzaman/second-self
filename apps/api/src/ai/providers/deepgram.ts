import { openAsBlob } from "node:fs";
import { cost } from "../prices";
import { AiError, NotConfigured, SPEECH_BUDGET_MS, type TranscribeOptions, type Transcription } from "../types";
import { envKeyFrom, requestJson } from "./http";
import { paragraphSegments, paragraphStarts, round, speechLanguages, spokenWord } from "./speech";

// Deepgram's pre-recorded speech-to-text: one synchronous request with the
// audio as its body, over the REST API with fetch. Docs read 2026-11-29:
//   https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded.md
//   https://developers.deepgram.com/docs/pre-recorded-audio.md (2 GB per file; 10 minutes of processing at most)
//   https://developers.deepgram.com/docs/smart-format.md, /docs/paragraphs.md, /docs/confidence.md
//   https://developers.deepgram.com/docs/multilingual-code-switching.md, /docs/language-detection.md
//   https://developers.deepgram.com/trust-security/your-data.md
//
// Every request carries mip_opt_out=true. Deepgram's docs: by default request
// audio and transcripts are "Retained to improve our models"; with the opt-out
// they are kept "only for the duration needed to process the request". It is a
// per-request parameter, so it is part of the one URL this provider builds, set
// last and from nothing a caller can change. Deepgram stores no transcript, so
// there is nothing to delete afterwards.
//
// The language: Deepgram's detect_language picks one language from a list of
// 35 that does not include Hebrew, so instead nova-3's multilingual mode
// (language=multi, which covers English and Hebrew and switches between them)
// is used, hinted toward SPEECH_LANGUAGES. It is billed at the multilingual
// rate. A language named by the caller is used as it is, at the monolingual rate.

const BASE_URL = "https://api.deepgram.com";
const VENDOR = "Deepgram";
const KEY = "SECOND_SELF_DEEPGRAM_API_KEY";
/** The older generic name, read when the app's own is unset or blank. */
const FALLBACK_KEY = "DEEPGRAM_API_KEY";
/** Deepgram stops a request that has processed for 10 minutes (504); this leaves room for the upload too. */
const TIMEOUT_MS = 20 * 60_000;

/** The Deepgram key (SECOND_SELF_DEEPGRAM_API_KEY, then DEEPGRAM_API_KEY), trimmed, or undefined when both are unset or blank. */
export function deepgramKey(): string | undefined {
  return envKeyFrom(KEY, FALLBACK_KEY)?.key;
}

interface DgWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
}

interface DgAlternative {
  transcript?: string;
  confidence?: number;
  languages?: string[];
  words?: DgWord[];
  paragraphs?: { transcript?: string; paragraphs?: { num_words?: number; start?: number; end?: number; sentences?: unknown[] }[] };
  [key: string]: unknown;
}

interface DgResponse {
  metadata?: { duration?: number; [key: string]: unknown };
  results?: { channels?: { detected_language?: string; alternatives?: DgAlternative[]; [key: string]: unknown }[]; [key: string]: unknown };
}

/**
 * The request's query. The caller chooses only the model and the language
 * (or the languages to hint at); smart formatting, paragraphs and the opt-out
 * are always on, and the opt-out is set last.
 */
export function listenQuery(model: string, language: string | null, hints: string[]): URLSearchParams {
  const query = new URLSearchParams({ model, language: language ?? "multi", smart_format: "true", punctuate: "true", paragraphs: "true" });
  if (!language) for (const hint of hints) query.append("language_hint", hint);
  query.set("mip_opt_out", "true");
  return query;
}

export class DeepgramProvider {
  readonly provider = "deepgram";
  readonly wholeFiles = true;
  /** One request's whole time, within the speech budget. */
  readonly timeoutMs = Math.min(TIMEOUT_MS, SPEECH_BUDGET_MS);
  private apiKey: string;
  /** The setting the key was read from, named when the vendor refuses it. */
  private keyName: string;
  private baseUrl: string;
  private languages: string[];

  /** The key (see above) and the address are this app's own settings; nothing else in the environment is read. */
  constructor(readonly model: string) {
    const found = envKeyFrom(KEY, FALLBACK_KEY);
    if (!found) throw new NotConfigured(`${KEY} (or ${FALLBACK_KEY}) is not set`);
    this.apiKey = found.key;
    this.keyName = found.name;
    this.baseUrl = (process.env.SECOND_SELF_DEEPGRAM_BASE_URL?.trim() || BASE_URL).replace(/\/+$/, "");
    this.languages = speechLanguages();
  }

  async transcribe(file: string, options: TranscribeOptions = {}): Promise<Transcription> {
    const language = options.language ?? null;
    const response = (await requestJson(
      VENDOR,
      `${this.baseUrl}/v1/listen?${listenQuery(this.model, language, this.languages)}`,
      {
        method: "POST",
        headers: { authorization: `Token ${this.apiKey}`, "content-type": options.contentType ?? "application/octet-stream" },
        body: await openAsBlob(file),
      },
      this.timeoutMs,
      { keyName: this.keyName, signal: options.signal },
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
    const priced = language ? this.model : `${this.model}-multilingual`;

    return {
      text: (alternative.transcript ?? words.map((word) => word.text).join(" ")).trim(),
      words,
      paragraph_starts: starts,
      segments: paragraphSegments(words, starts),
      // In multilingual mode, the languages heard, most words first.
      language: language ?? alternative.languages?.[0] ?? channel?.detected_language ?? null,
      duration_ms: seconds === null ? null : Math.round(seconds * 1000),
      provider: this.provider,
      model: this.model,
      // An unknown duration is an unknown cost, not a cost of nothing.
      usage: seconds === null ? {} : { audio_seconds: seconds },
      cost_usd: seconds === null ? null : cost(priced, { audio_seconds: seconds }),
      raw: kept(response),
    };
  }
}

/**
 * The answer as kept in the pipeline run: metadata, the languages heard and the
 * paragraph counts and times. The words, sentences and text are stored once,
 * in the transcript, so they are left out here.
 */
function kept(response: DgResponse): unknown {
  return {
    ...response,
    results: {
      ...response.results,
      channels: (response.results?.channels ?? []).map((channel) => ({
        ...channel,
        alternatives: (channel.alternatives ?? []).map(({ transcript: _text, words, paragraphs, ...rest }) => ({
          ...rest,
          word_count: words?.length ?? 0,
          paragraphs: (paragraphs?.paragraphs ?? []).map(({ sentences: _sentences, ...paragraph }) => paragraph),
        })),
      })),
    },
  };
}
