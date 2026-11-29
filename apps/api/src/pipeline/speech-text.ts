import type { SpeechSegment, SpokenWord, Transcription } from "../ai/types";
import type { Rulebook, TimingSpan, UncertainSpan } from "../db/schema";
import { param } from "../domain/rulebooks";
import { tokens } from "../domain/text-alignment";

// Turns what a speech service returned into the transcript text, its timing
// spans and its unsure spans. Pure: no database, no files, so the speech
// comparison command uses it exactly as the normalize pass does.

type Rules = Pick<Rulebook, "params">;

export interface Piece {
  offset_ms: number;
  result: Pick<Transcription, "segments" | "words" | "paragraph_starts" | "provider">;
}

export interface Assembled {
  text: string;
  segments: TimingSpan[];
  uncertain: UncertainSpan[];
}

/**
 * True when the rules say to judge words one by one, every piece has its
 * words, and the service rates words at all. A word it left unrated is simply
 * not flagged; the recording keeps its words and paragraph breaks.
 */
export function ratesWords(pieces: Piece[], rulebook: Rules): boolean {
  if (param<unknown>(rulebook, "speech_word_min_confidence", null) === null) return false;
  if (pieces.length === 0 || !pieces.every(({ result }) => (result.words?.length ?? 0) > 0)) return false;
  return pieces.some(({ result }) => result.words!.some((word) => typeof word.confidence === "number"));
}

/** The text, timing and unsure spans, by word when the rules and the service allow it, otherwise by segment. */
export function assembleSpeech(pieces: Piece[], rulebook: Rules): Assembled {
  return ratesWords(pieces, rulebook) ? assembleWords(pieces, rulebook) : assemble(pieces, rulebook);
}

/** The confidence below which a word from this provider is flagged. */
export function wordThreshold(rulebook: Rules, provider: string): number {
  const setting = param<unknown>(rulebook, "speech_word_min_confidence", null);
  if (typeof setting === "number") return setting;
  const table = (setting && typeof setting === "object" ? setting : {}) as Record<string, unknown>;
  const value = table[provider] ?? table.default;
  return typeof value === "number" ? value : 0.5;
}

/**
 * Builds the text from the service's own words, so every character offset is
 * exact: words joined by a space, paragraphs by a blank line (when the rules say
 * so). Timing is kept every few words from the words' own times, never across a
 * paragraph. A word rated below the provider's threshold is flagged; flagged
 * neighbours in one paragraph become one span, with the lowest confidence in it.
 */
export function assembleWords(pieces: Piece[], rulebook: Rules): Assembled {
  const timingWords = Math.max(1, param(rulebook, "timing_words", 8));
  const paragraphs = param<boolean>(rulebook, "speech_paragraphs", false) === true;
  let text = "";
  const spans: TimingSpan[] = [];
  const uncertain: UncertainSpan[] = [];

  for (const { offset_ms, result } of pieces) {
    const threshold = wordThreshold(rulebook, result.provider);
    const words = result.words ?? [];
    const starts = new Set(paragraphs ? (result.paragraph_starts ?? []) : []);

    // Each paragraph's words, with where each sits in the text.
    let paragraph: { word: SpokenWord; start: number; stop: number }[] = [];
    const close = () => {
      for (let first = 0; first < paragraph.length; first += timingWords) {
        const group = paragraph.slice(first, first + timingWords);
        spans.push({ start_char: group[0]!.start, end_char: group.at(-1)!.stop, start_ms: group[0]!.word.start_ms + offset_ms, end_ms: group.at(-1)!.word.end_ms + offset_ms });
      }
      let run: typeof paragraph = [];
      const flag = () => {
        if (run.length === 0) return;
        const start = run[0]!.start;
        const stop = run.at(-1)!.stop;
        const lowest = Math.min(...run.map((item) => item.word.confidence ?? 1));
        uncertain.push({ start_char: start, end_char: stop, text: text.slice(start, stop), reason: "hard to hear", confidence: lowest });
        run = [];
      };
      for (const item of paragraph) {
        if ((item.word.confidence ?? 1) < threshold) run.push(item);
        else flag();
      }
      flag();
      paragraph = [];
    };

    words.forEach((word, index) => {
      const said = word.text.normalize("NFC").replace(/\s+/g, " ").trim();
      if (!said) return;
      const breaks = text.length > 0 && index > 0 && starts.has(index);
      if (breaks) close();
      if (text) text += breaks ? "\n\n" : " ";
      const start = text.length;
      text += said;
      paragraph.push({ word, start, stop: text.length });
    });
    close();
  }
  return { text, segments: spans, uncertain };
}

/**
 * Joins the chunk transcripts into one text. Timing is kept every few words
 * (from the model's word times), so a moment that starts mid-sentence still
 * knows where it starts in the recording. Segments the model was unsure about
 * are flagged whole.
 */
export function assemble(pieces: { offset_ms: number; result: Pick<Transcription, "segments"> }[], rulebook: Rules): Assembled {
  const minConfidence = param(rulebook, "speech_min_confidence", 0.5);
  const maxNoSpeech = param(rulebook, "speech_max_no_speech", 0.6);
  const timingWords = param(rulebook, "timing_words", 8);
  let text = "";
  const spans: TimingSpan[] = [];
  const uncertain: UncertainSpan[] = [];

  for (const { offset_ms, result } of pieces) {
    for (const segment of result.segments) {
      const words = clean(segment.text);
      if (!words) continue;

      if (text) text += " ";
      const startChar = text.length;
      text += words;
      for (const span of timedSpans(words, segment, timingWords)) {
        span.start_char += startChar;
        span.end_char += startChar;
        if (span.start_ms !== undefined && span.end_ms !== undefined) {
          span.start_ms += offset_ms;
          span.end_ms += offset_ms;
        }
        if (segment.confidence !== undefined) span.confidence = segment.confidence;
        spans.push(span);
      }

      const low = segment.confidence !== undefined && segment.confidence < minConfidence;
      const silent = segment.no_speech_prob !== undefined && segment.no_speech_prob > maxNoSpeech;
      if (!low && !silent) continue;

      const flagged: UncertainSpan = { start_char: startChar, end_char: text.length, text: words, reason: silent ? "may not be speech" : "hard to hear" };
      if (segment.confidence !== undefined) flagged.confidence = segment.confidence;
      uncertain.push(flagged);
    }
  }
  return { text, segments: spans, uncertain };
}

/**
 * One span per few words when word times are known, otherwise one span for the
 * whole segment. The model's word list has no punctuation and can differ
 * slightly from the text, so words are matched by position.
 */
function timedSpans(text: string, segment: SpeechSegment, timingWords: number): TimingSpan[] {
  const whole: TimingSpan = { start_char: 0, end_char: text.length };
  if (segment.start_ms !== undefined && segment.end_ms !== undefined) {
    whole.start_ms = segment.start_ms;
    whole.end_ms = segment.end_ms;
  }
  const words = tokens(text);
  const times = segment.words ?? [];
  if (times.length === 0 || words.length <= timingWords) return [whole];

  const timeFor = (index: number) => times[words.length === times.length ? index : Math.floor((index * times.length) / words.length)]!;
  const spans: TimingSpan[] = [];
  for (let first = 0; first < words.length; first += timingWords) {
    const group = words.slice(first, first + timingWords);
    spans.push({
      start_char: group[0]!.start,
      end_char: group[group.length - 1]!.stop,
      start_ms: timeFor(first).start_ms,
      end_ms: timeFor(first + group.length - 1).end_ms,
    });
  }
  return spans;
}

export function clean(text: string): string {
  return String(text ?? "")
    .normalize("NFC")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
