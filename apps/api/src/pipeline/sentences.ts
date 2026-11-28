// Splits text into sentences with their character offsets. Moments are always
// whole runs of sentences, so their offsets into the transcript are exact.

export interface Sentence {
  text: string;
  start_char: number;
  end_char: number;
  paragraph_start: boolean;
}

const BOUNDARY = /(?<=[.!?…。！？])["'”’)\]]*\s+|\n+/g;
const CLAUSE = /(?<=[,;:])\s+|\s+[–—-]\s+/g;

/**
 * Speech-to-text does not always punctuate. A "sentence" longer than this is
 * cut at clause breaks so a moment never has to swallow a whole ramble.
 */
export const MAX_CHARS = 140;

export function splitSentences(text: string, maxChars = MAX_CHARS): Sentence[] {
  return detect(text).flatMap((sentence) => (sentence.text.length > maxChars ? clauses(sentence, maxChars) : [sentence]));
}

function detect(text: string): Sentence[] {
  const sentences: Sentence[] = [];
  let position = 0;
  let paragraphStart = true;

  const take = (stop: number, separator: string | null) => {
    const piece = text.slice(position, stop);
    const leading = piece.length - piece.trimStart().length;
    const stripped = piece.trim();
    if (stripped) {
      const start = position + leading;
      sentences.push({ text: stripped, start_char: start, end_char: start + stripped.length, paragraph_start: paragraphStart });
      paragraphStart = false;
    }
    if (separator && (separator.match(/\n/g)?.length ?? 0) >= 2) paragraphStart = true;
  };

  for (const match of text.matchAll(BOUNDARY)) {
    // Closing quotes and brackets matched by the boundary belong to the sentence.
    const closing = match[0].match(/^["'”’)\]]*/)![0].length;
    take(match.index + closing, match[0]);
    position = match.index + match[0].length;
  }
  take(text.length, null);
  return sentences;
}

/** Cuts one long sentence at clause breaks into pieces of roughly maxChars. */
function clauses(sentence: Sentence, maxChars: number): Sentence[] {
  const breaks = Array.from(sentence.text.matchAll(CLAUSE), (match) => [match.index, match.index + match[0].length] as const);
  const pieces: [number, number][] = [];
  let start = 0;

  breaks.forEach(([stop, resume], index) => {
    const nextStop = breaks[index + 1]?.[0] ?? sentence.text.length;
    if (nextStop - start <= maxChars) return;

    if (stop > start) pieces.push([start, stop]);
    start = resume;
  });
  pieces.push([start, sentence.text.length]);

  return pieces.map(([from, to], index) => ({
    text: sentence.text.slice(from, to),
    start_char: sentence.start_char + from,
    end_char: sentence.start_char + to,
    paragraph_start: index === 0 && sentence.paragraph_start,
  }));
}
