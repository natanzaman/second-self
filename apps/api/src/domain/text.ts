// Small text helpers the domain shares.

/** Collapses every run of whitespace to one space and trims the ends. */
export function squish(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Cuts text to at most `length` characters, at a word break, ending in "...". */
export function truncateWords(text: string, length: number): string {
  if (text.length <= length) return text;
  const room = length - 3;
  const cut = text.lastIndexOf(" ", room);
  return `${text.slice(0, cut > 0 ? cut : room)}...`;
}

export const PREVIEW_LENGTH = 320;

export function preview(text: string): string | null {
  return truncateWords(squish(text), PREVIEW_LENGTH) || null;
}
