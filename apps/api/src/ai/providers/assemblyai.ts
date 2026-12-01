import { openAsBlob } from "node:fs";
import { cost } from "../prices";
import { AiError, NotConfigured, SPEECH_BUDGET_MS, TransientError, VendorRejected, type TranscribeOptions, type TranscriptLedger, type Transcription } from "../types";
import { envKeyFrom, errorName, requestJson, stopped } from "./http";
import { paragraphSegments, paragraphStarts, speechLanguages, spokenWord } from "./speech";

// AssemblyAI's asynchronous speech-to-text, over its REST API with fetch (the
// SDK would only wrap these same five calls). Docs read 2026-11-29:
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/files/upload.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/submit.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/get.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/get-paragraphs.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/delete.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/language-detection.md
//   https://www.assemblyai.com/docs/pre-recorded-audio/rate-limits.md
//
// One recording is one transcript, whatever its length: an upload may be 2.2 GB
// and a transcript 10 hours. The flow is upload, submit, poll, read the words
// and the paragraphs, then DELETE the transcript, which (the docs say) also
// deletes the uploaded file at once. Without that, AssemblyAI keeps the upload
// 24 to 48 hours and the transcript 30 days.
//
// With a ledger (the normalize pass gives one), the transcript's id is
// recorded the moment AssemblyAI returns it. A wait that runs out, a stopped
// job or a passing outage leaves it on record and at AssemblyAI, and the
// job's retry picks it up again instead of uploading anew. A delete that fails
// stays on record for the clean-up job (src/domain/vendor-transcripts.ts).
// The delete docs say nothing about deleting a transcript still queued or
// processing, so this app never tries to while a retry may still want it.
//
// Whether AssemblyAI may train on the audio is an account setting, not a
// request parameter: a paid account's Owner or Admin switches it off on the
// dashboard's Data Controls page; free accounts cannot. See the README.

const BASE_URL = "https://api.assemblyai.com";
const VENDOR = "AssemblyAI";
const PROVIDER = "assemblyai";
const KEY = "SECOND_SELF_ASSEMBLYAI_API_KEY";
/** The older generic name, read when the app's own is unset or blank. */
const FALLBACK_KEY = "ASSEMBLYAI_API_KEY";
const REQUEST_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 30 * 60_000;
const GONE = Symbol("gone");

export interface PollTiming {
  /** The first wait between polls. The docs' own examples wait 3 seconds. */
  pollMs: number;
  /** The longest wait between polls (the polling limit is 60 a minute per transcript). */
  maxPollMs: number;
  /** How long one call may take in all, upload included, before giving up for now (the job retries later). */
  maxWaitMs: number;
}

const DEFAULT_TIMING: PollTiming = { pollMs: 3000, maxPollMs: 15_000, maxWaitMs: SPEECH_BUDGET_MS };

/** The AssemblyAI key (SECOND_SELF_ASSEMBLYAI_API_KEY, then ASSEMBLYAI_API_KEY), trimmed, or undefined when both are unset or blank. */
export function assemblyAiKey(): string | undefined {
  return envKeyFrom(KEY, FALLBACK_KEY)?.key;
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
  readonly provider = PROVIDER;
  readonly wholeFiles = true;
  private apiKey: string;
  /** The setting the key was read from, named when the vendor refuses it. */
  private keyName: string;
  private baseUrl: string;
  private timing: PollTiming;
  private languages: string[];

  /** The key (see above) and the address are this app's own settings; nothing else in the environment is read. */
  constructor(
    readonly model: string,
    timing: Partial<PollTiming> = {},
  ) {
    const found = envKeyFrom(KEY, FALLBACK_KEY);
    if (!found) throw new NotConfigured(`${KEY} (or ${FALLBACK_KEY}) is not set`);
    this.apiKey = found.key;
    this.keyName = found.name;
    this.baseUrl = (process.env.SECOND_SELF_ASSEMBLYAI_BASE_URL?.trim() || BASE_URL).replace(/\/+$/, "");
    this.timing = { ...DEFAULT_TIMING, ...timing };
    this.languages = speechLanguages();
  }

  async transcribe(file: string, options: TranscribeOptions = {}): Promise<Transcription> {
    const deadline = Date.now() + this.timing.maxWaitMs;
    const recorded = options.ledger ? await options.ledger.pending(PROVIDER) : null;
    if (recorded) {
      const resumed = await this.finish(recorded, deadline, options, true);
      if (resumed !== GONE) return resumed;
    }
    const id = await this.submit(file, options, deadline);
    return (await this.finish(id, deadline, options, false)) as Transcription;
  }

  /**
   * Deletes a transcript, and its uploaded audio, at AssemblyAI. True when it is
   * gone (deleted now, or not found); otherwise the status says why not.
   */
  async deleteTranscript(id: string): Promise<{ deleted: boolean; status: string }> {
    try {
      const response = await fetch(`${this.baseUrl}/v2/transcript/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { authorization: this.apiKey },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.arrayBuffer(); // the deleted transcript; not read
      return { deleted: response.ok || response.status === 404, status: String(response.status) };
    } catch (error) {
      return { deleted: false, status: errorName(error) };
    }
  }

  /** Uploads the recording and submits it; the transcript's id is on record before anything else happens. */
  private async submit(file: string, options: TranscribeOptions, deadline: number): Promise<string> {
    const uploaded = (await this.call("POST", "/v2/upload", options.signal, {
      body: await openAsBlob(file),
      headers: { "content-type": "application/octet-stream" },
      timeoutMs: Math.max(1000, Math.min(UPLOAD_TIMEOUT_MS, deadline - Date.now())),
    })) as { upload_url?: unknown };
    if (typeof uploaded?.upload_url !== "string") throw new AiError(`${VENDOR} returned something that is not a valid answer`);

    const submitted = (await this.call("POST", "/v2/transcript", options.signal, {
      body: JSON.stringify({
        audio_url: uploaded.upload_url,
        speech_models: [this.model],
        // A language named by the caller is used as it is; otherwise AssemblyAI detects it,
        // guided toward the owner's languages (SPEECH_LANGUAGES).
        ...(options.language ? { language_code: options.language } : { language_detection: true, language_detection_options: { expected_languages: this.languages } }),
        punctuate: true,
        format_text: true,
        // Filler words, stutters and false starts left out, as whisper-1 and Deepgram do by default.
        disfluencies: false,
      }),
      headers: { "content-type": "application/json" },
    })) as { id?: unknown };
    if (typeof submitted?.id !== "string" || !/^[\w-]{1,128}$/.test(submitted.id)) throw new AiError(`${VENDOR} returned something that is not a valid answer`);
    await options.ledger?.submitted(PROVIDER, submitted.id);
    return submitted.id;
  }

  /**
   * Waits for one transcript and reads it. It is deleted afterwards, unless the
   * wait ended for now (timeout, stop, outage) and a ledger keeps it for the retry.
   */
  private async finish(id: string, deadline: number, options: TranscribeOptions, resumed: boolean): Promise<Transcription | typeof GONE> {
    let leave = false;
    try {
      const transcript = await this.poll(id, deadline, options.signal);
      if (transcript.status === "error") throw new AiError(`${VENDOR} could not transcribe this recording (status error)`);
      const paragraphs = (await this.call("GET", `/v2/transcript/${encodeURIComponent(id)}/paragraphs`, options.signal)) as AaiParagraphs;
      return this.result(transcript, paragraphs ?? {});
    } catch (error) {
      if (resumed && error instanceof VendorRejected && error.status === 404) {
        // Already gone at AssemblyAI (deleted, or expired): forget it and start afresh.
        leave = true;
        await options.ledger?.deleted(PROVIDER, id);
        return GONE;
      }
      if (options.ledger && error instanceof TransientError) leave = true;
      throw error;
    } finally {
      if (!leave) await this.forget(id, options.ledger);
    }
  }

  /** Polls until the transcript is completed or failed, waiting longer each time, until the deadline or the job's stop. */
  private async poll(id: string, deadline: number, signal: AbortSignal | undefined): Promise<AaiTranscript> {
    let wait = this.timing.pollMs;
    for (;;) {
      try {
        const transcript = (await this.call("GET", `/v2/transcript/${encodeURIComponent(id)}`, signal)) as AaiTranscript;
        if (transcript?.status === "completed" || transcript?.status === "error") return transcript;
      } catch (error) {
        // A rate limit or a passing outage while waiting is waited out like "still processing"; a stop is not.
        if (!(error instanceof TransientError) || signal?.aborted) throw error;
      }
      if (Date.now() + wait > deadline) throw new TransientError(`${VENDOR} did not finish the transcript in time`);
      await pause(wait, signal);
      wait = Math.min(this.timing.maxPollMs, Math.round(wait * 1.5));
    }
  }

  /** Deletes the transcript. A failure is logged by the transcript's id and the status alone, never fails the entry, and stays on record. */
  private async forget(id: string, ledger: TranscriptLedger | undefined): Promise<void> {
    const outcome = await this.deleteTranscript(id);
    if (outcome.deleted) {
      await ledger?.deleted(PROVIDER, id);
      return;
    }
    console.warn(`${VENDOR} transcript ${id} was not deleted (${outcome.status})`);
    await ledger?.undeleted(PROVIDER, id, outcome.status);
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

    // Kept in the pipeline run: the answer's metadata, less the link to the
    // uploaded audio, and the words and text (stored once, in the transcript)
    // replaced by counts.
    const { audio_url: _link, text: _text, words: _words, ...kept } = transcript;
    const raw = {
      transcript: { ...kept, word_count: transcript.words?.length ?? 0 },
      paragraphs: {
        ...paragraphs,
        paragraphs: (paragraphs.paragraphs ?? []).map(({ words: inParagraph, text: _said, ...rest }) => ({ ...rest, word_count: inParagraph?.length ?? 0 })),
      },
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
      // An unknown duration is an unknown cost, not a cost of nothing.
      usage: seconds === null ? {} : { audio_seconds: seconds },
      cost_usd: seconds === null ? null : cost(model, { audio_seconds: seconds }),
      raw,
    };
  }

  private call(method: string, path: string, signal: AbortSignal | undefined, options: { body?: RequestInit["body"]; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<unknown> {
    return requestJson(
      VENDOR,
      `${this.baseUrl}${path}`,
      { method, headers: { authorization: this.apiKey, ...options.headers }, body: options.body },
      options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      { keyName: this.keyName, signal },
    );
  }
}

/** Waits, unless the job is stopped first. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(stopped(VENDOR));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(stopped(VENDOR));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
