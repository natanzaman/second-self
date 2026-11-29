import { NotConfigured, type SpeechSegment, type SpokenWord } from "../types";

// What the dedicated speech services have in common: words with their own
// times and confidence, and paragraphs found by the service.

export function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** A confidence as the app stores it: 0 to 1, three places. */
export function confidence(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return round(Math.min(1, Math.max(0, value)), 3);
}

/** A word as the app keeps it, or null when the vendor's entry has no text or no usable times. */
export function spokenWord(text: unknown, startMs: unknown, endMs: unknown, score: unknown): SpokenWord | null {
  const clean = String(text ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
  if (!clean || typeof startMs !== "number" || typeof endMs !== "number" || !Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const word: SpokenWord = { text: clean, start_ms: Math.round(startMs), end_ms: Math.max(Math.round(startMs), Math.round(endMs)) };
  const rated = confidence(score);
  if (rated !== undefined) word.confidence = rated;
  return word;
}

/**
 * Where paragraphs begin, as word indexes. The vendor's own word count per
 * paragraph is trusted when it adds up to the whole; otherwise each paragraph is
 * placed at the word that starts when it starts; failing that, there are none.
 */
export function paragraphStarts(wordStarts: number[], paragraphs: { words: number; start_ms: number }[]): number[] {
  if (wordStarts.length === 0) return [];
  if (paragraphs.length === 0) return [0];
  if (paragraphs.every((paragraph) => paragraph.words > 0) && paragraphs.reduce((sum, paragraph) => sum + paragraph.words, 0) === wordStarts.length) {
    const starts: number[] = [];
    let index = 0;
    for (const paragraph of paragraphs) {
      starts.push(index);
      index += paragraph.words;
    }
    return starts;
  }

  const starts: number[] = [];
  for (const paragraph of paragraphs) {
    const after = starts.at(-1) ?? -1;
    const index = wordStarts.findIndex((start, i) => i > after && start === paragraph.start_ms);
    if (index < 0) return [0];
    starts.push(index);
  }
  if (starts[0] !== 0) starts.unshift(0);
  return starts;
}

/**
 * One segment per paragraph: the words' text joined by spaces, its time span,
 * its words, and as its confidence the lowest of its words' (so whatever reads
 * only segments still sees every doubtful word).
 */
export function paragraphSegments(words: SpokenWord[], starts: number[]): SpeechSegment[] {
  const bounds = starts.length > 0 ? starts : [0];
  return bounds
    .map((first, index) => words.slice(first, bounds[index + 1] ?? words.length))
    .filter((group) => group.length > 0)
    .map((group) => {
      const segment: SpeechSegment = { text: group.map((word) => word.text).join(" "), start_ms: group[0]!.start_ms, end_ms: group.at(-1)!.end_ms, words: group };
      const rated = group.map((word) => word.confidence).filter((value): value is number => typeof value === "number");
      if (rated.length > 0) segment.confidence = Math.min(...rated);
      return segment;
    });
}

/** The languages the owner speaks, which detection is guided toward: SPEECH_LANGUAGES, "en,he" by default. */
export function speechLanguages(): string[] {
  const setting = process.env.SPEECH_LANGUAGES?.trim() || "en,he";
  const codes = setting.split(",").map((code) => code.trim()).filter(Boolean);
  const bad = codes.find((code) => !/^[a-z]{2,3}(-[A-Za-z0-9]{2,4})?$/.test(code));
  if (bad !== undefined || codes.length === 0) throw new NotConfigured(`SPEECH_LANGUAGES must be language codes separated by commas, such as "en,he"`);
  return codes;
}
