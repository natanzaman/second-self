import { diffArrays } from "diff";
import type { TimingSpan } from "../db/schema";

// Carries recording timestamps from one version of a transcript to the next.
// When you correct a misheard word, the segments keep pointing at the right
// stretch of audio.

export interface Token {
  word: string;
  start: number;
  stop: number;
}

export function tokens(text: string): Token[] {
  const result: Token[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    result.push({ word: match[0], start: match.index, stop: match.index + match[0].length });
  }
  return result;
}

export function remapSegments(oldText: string, newText: string, segments: TimingSpan[]): TimingSpan[] {
  if (!segments || segments.length === 0) return [];

  const oldTokens = tokens(oldText);
  const newTokens = tokens(newText);
  if (oldTokens.length === 0 || newTokens.length === 0) return [];

  const map = wordMap(oldTokens.map((token) => token.word), newTokens.map((token) => token.word));
  let cursor = 0;
  let floor = 0;
  const remapped: TimingSpan[] = [];

  for (const segment of segments) {
    while (cursor < oldTokens.length && oldTokens[cursor]!.stop <= segment.start_char) cursor += 1;
    const mapped: number[] = [];
    for (let index = cursor; index < oldTokens.length && oldTokens[index]!.start < segment.end_char; index += 1) {
      const target = map[index];
      if (target !== null && target !== undefined) mapped.push(target);
    }
    if (mapped.length === 0) continue;

    const startChar = Math.max(newTokens[Math.min(...mapped)]!.start, floor);
    const endChar = newTokens[Math.max(...mapped)]!.stop;
    if (endChar <= startChar) continue;

    floor = endChar;
    remapped.push({ ...segment, start_char: startChar, end_char: endChar });
  }
  return remapped;
}

/**
 * Maps each old word index to its new index, or null when the word was removed.
 * The unchanged head and tail are matched directly so only the edited middle
 * needs a real diff, which keeps hour-long transcripts fast.
 */
export function wordMap(oldWords: string[], newWords: string[]): (number | null)[] {
  const map: (number | null)[] = new Array(oldWords.length).fill(null);
  const limit = Math.min(oldWords.length, newWords.length);

  let head = 0;
  while (head < limit && oldWords[head] === newWords[head]) head += 1;
  for (let i = 0; i < head; i += 1) map[i] = i;

  let tail = 0;
  while (tail < limit - head && oldWords[oldWords.length - 1 - tail] === newWords[newWords.length - 1 - tail]) tail += 1;
  for (let i = 0; i < tail; i += 1) map[oldWords.length - 1 - i] = newWords.length - 1 - i;

  const oldMiddle = oldWords.slice(head, oldWords.length - tail);
  const newMiddle = newWords.slice(head, newWords.length - tail);

  // Walk the diff. A run of removed words next to a run of added words is a
  // replacement: pair them off in order, so a corrected word keeps its time.
  let oldIndex = head;
  let newIndex = head;
  const changes = diffArrays(oldMiddle, newMiddle);
  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i]!;
    const count = change.value.length;
    if (!change.added && !change.removed) {
      for (let k = 0; k < count; k += 1) map[oldIndex + k] = newIndex + k;
      oldIndex += count;
      newIndex += count;
      continue;
    }

    const next = changes[i + 1];
    const paired = next && (change.removed ? next.added : next.removed);
    if (paired) {
      const removed = change.removed ? count : next.value.length;
      const added = change.added ? count : next.value.length;
      for (let k = 0; k < Math.min(removed, added); k += 1) map[oldIndex + k] = newIndex + k;
      oldIndex += removed;
      newIndex += added;
      i += 1;
    } else if (change.removed) {
      oldIndex += count;
    } else {
      newIndex += count;
    }
  }
  return map;
}
