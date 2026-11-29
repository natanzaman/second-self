import { openAsBlob } from "node:fs";
import { cost } from "../prices";
import { AiError, NotConfigured, TransientError, type Transcription } from "../types";
import { requestJson } from "./http";
import { paragraphSegments, paragraphStarts, spokenWord } from "./speech";

// AssemblyAI's asynchronous speech-to-text, over its REST API with fetch (the
// SDK would only wrap these same five calls). Docs read 2026-11-29:
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/files/upload.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/submit.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/get.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/get-paragraphs.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/delete.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/rate-limits.md
//
// One recording is one transcript, whatever its length: an upload may be 2.2 GB
// and a transcript 10 hours. The flow is upload, submit, poll, read the words
// and the paragraphs, then DELETE the transcript, which (the docs say) also
// deletes the uploaded file at once. Without that, AssemblyAI keeps the upload
// 24 to 48 hours and the transcript 30 days.
//
// Whether AssemblyAI may train on the audio is an account setting, not a
// request parameter: a paid account's Owner or Admin switches it off on the
// dashboard's Data Controls page; free accounts cannot. See the README.

const BASE_URL = "https://api.assemblyai.com";
const VENDOR = "AssemblyAI";
const REQUEST_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 30 * 60_000;

export interface PollTiming {
  /** The first wait between polls. The docs' own examples wait 3 seconds. */
  pollMs: number;
  /** The longest wait between polls (the polling limit is 60 a minute per transcript). */
  maxPollMs: number;
  /** How long to wait in all before giving up for now (the job retries later). */
  maxWaitMs: number;
}

const DEFAULT_TIMING: PollTiming = { pollMs: 3000, maxPollMs: 15_000, maxWaitMs: 60 * 60_000 };

/** The AssemblyAI key, or undefined when unset or empty. */
export function assemblyAiKey(): string | undefined {
  return process.env.ASSEMBLYAI_API_KEY || undefined;
}

interface AaiWord {
  text?: string;
  start?: number;
  end?: number;
  confidence?: number;
}

interface AaiTranscript {
  id?: string;
  status?: string;
  text?: string | null;
  words?: AaiWord[] | null;
  language_code?: string | null;
  audio_duration?: number | null;
  speech_model_used?: string | null;
  audio_url?: string;
  [key: string]: unknown;
}

interface AaiParagraphs {
  paragraphs?: { text?: string; start?: number; end?: number; confidence?: number; words?: AaiWord[] }[];
  [key: string]: unknown;
}

export class AssemblyAiProvider {
  readonly provider = "assemblyai";
  readonly wholeFiles = true;
  private apiKey: string;
  private baseUrl: string;
  private timing: PollTiming;

  /** The key and address are this app's own settings; nothing else in the environment is read. */
  constructor(
    readonly model: string,
    timing: Partial<PollTiming> = {},
  ) {
    const key = assemblyAiKey();
    if (!key) throw new NotConfigured("ASSEMBLYAI_API_KEY is not set");
    this.apiKey = key;
    this.baseUrl = (process.env.SECOND_SELF_ASSEMBLYAI_BASE_URL || BASE_URL).replace(/\/+$/, "");
    this.timing = { ...DEFAULT_TIMING, ...timing };
  }

  async transcribe(file: string, options: { language?: string; contentType?: string } = {}): Promise<Transcription> {
    const uploaded = (await this.call("POST", "/v2/upload", {
      body: await openAsBlob(file),
      headers: { "content-type": "application/octet-stream" },
      timeoutMs: UPLOAD_TIMEOUT_MS,
    })) as { upload_url?: unknown };
    if (typeof uploaded?.upload_url !== "string") throw new AiError(`${VENDOR} returned something that is not a valid answer`);

    const submitted = (await this.call("POST", "/v2/transcript", {
      body: JSON.stringify({
        audio_url: uploaded.upload_url,
        speech_models: [this.model],
        language_code: options.language ?? "en",
        punctuate: true,
        format_text: true,
        // Filler words, stutters and false starts left out, as whisper-1 and Deepgram do by default.
        disfluencies: false,
      }),
      headers: { "content-type": "application/json" },
    })) as { id?: unknown };
    if (typeof submitted?.id !== "string" || !submitted.id) throw new AiError(`${VENDOR} returned something that is not a valid answer`);
    const id = submitted.id;

    // From here on a transcript exists at AssemblyAI. However this ends, it is deleted.
    try {
      const transcript = await this.poll(id);
      if (transcript.status === "error") throw new AiError(`${VENDOR} could not transcribe this recording (status error)`);
      const paragraphs = (await this.call("GET", `/v2/transcript/${encodeURIComponent(id)}/paragraphs`)) as AaiParagraphs;
      return this.result(transcript, paragraphs ?? {});
    } finally {
      await this.forget(id);
    }
  }

  /** Polls until the transcript is completed or failed, waiting longer each time, within a bounded total. */
  private async poll(id: string): Promise<AaiTranscript> {
    const deadline = Date.now() + this.timing.maxWaitMs;
    let wait = this.timing.pollMs;
    for (;;) {
      try {
        const transcript = (await this.call("GET", `/v2/transcript/${encodeURIComponent(id)}`)) as AaiTranscript;
        if (transcript?.status === "completed" || transcript?.status === "error") return transcript;
      } catch (error) {
        // A rate limit or a passing outage while waiting is waited out like "still processing".
        if (!(error instanceof TransientError)) throw error;
      }
      if (Date.now() + wait > deadline) throw new TransientError(`${VENDOR} did not finish the transcript in time`);
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(this.timing.maxPollMs, Math.round(wait * 1.5));
    }
  }

  /** Deletes the transcript and its uploaded audio at AssemblyAI. A failure is logged by its kind alone and never fails the entry. */
  private async forget(id: string): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v2/transcript/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { authorization: this.apiKey },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.arrayBuffer(); // the deleted transcript; not read
    } catch (error) {
      console.warn(`${VENDOR} transcript was not deleted (${error instanceof Error ? error.name : "unknown error"})`);
      return;
    }
    if (!response.ok) console.warn(`${VENDOR} transcript was not deleted (${response.status})`);
  }

  private result(transcript: AaiTranscript, paragraphs: AaiParagraphs): Transcription {
    const words = (transcript.words ?? []).map((word) => spokenWord(word.text, word.start, word.end, word.confidence)).filter((word) => word !== null);
    const found = (paragraphs.paragraphs ?? []).map((paragraph) => ({ words: paragraph.words?.length ?? 0, start_ms: Number(paragraph.start) }));
    const starts = paragraphStarts(
      words.map((word) => word.start_ms),
      found,
    );
    const seconds = typeof transcript.audio_duration === "number" ? transcript.audio_duration : null;
    const model = transcript.speech_model_used || this.model;

    // Kept in the pipeline run: the whole answer, less the link to the uploaded
    // audio, and each paragraph's words counted rather than repeated.
    const { audio_url: _link, ...kept } = transcript;
    const raw = {
      transcript: kept,
      paragraphs: { ...paragraphs, paragraphs: (paragraphs.paragraphs ?? []).map(({ words: inParagraph, ...rest }) => ({ ...rest, word_count: inParagraph?.length ?? 0 })) },
    };

    return {
      text: String(transcript.text ?? words.map((word) => word.text).join(" ")).trim(),
      words,
      paragraph_starts: starts,
      segments: paragraphSegments(words, starts),
      language: transcript.language_code ?? null,
      duration_ms: seconds === null ? null : Math.round(seconds * 1000),
      provider: this.provider,
      model,
      usage: { audio_seconds: seconds ?? 0 },
      cost_usd: cost(model, { audio_seconds: seconds ?? 0 }),
      raw,
    };
  }

  private call(method: string, path: string, options: { body?: RequestInit["body"]; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<unknown> {
    return requestJson(
      VENDOR,
      `${this.baseUrl}${path}`,
      { method, headers: { authorization: this.apiKey, ...options.headers }, body: options.body },
      options.timeoutMs ?? REQUEST_TIMEOUT_MS,
    );
  }
}
