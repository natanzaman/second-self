import { describe, expect, test } from "vitest";
import { MAX_CHARS, splitSentences } from "../src/pipeline/sentences";

describe("sentences", () => {
  test("offsets point back at the exact text", () => {
    const text = 'I slept badly. Why? No idea!\n\nNew paragraph here.  And "a quote." Then the end';
    const sentences = splitSentences(text);

    expect(sentences.map((s) => s.text)).toEqual(["I slept badly.", "Why?", "No idea!", "New paragraph here.", 'And "a quote."', "Then the end"]);
    for (const s of sentences) expect(text.slice(s.start_char, s.end_char)).toBe(s.text);
    expect(sentences.map((s) => s.paragraph_start)).toEqual([true, false, false, true, false, false]);
  });

  test("single line breaks separate sentences without starting a paragraph", () => {
    const sentences = splitSentences("first line\nsecond line");
    expect(sentences.map((s) => s.text)).toEqual(["first line", "second line"]);
    expect(sentences.map((s) => s.paragraph_start)).toEqual([true, false]);
  });

  test("a long unpunctuated run of speech is cut at clause breaks", () => {
    const text =
      "this morning I walked along the river and thought about the move, I am still not sure about Lisbon, " +
      "I should call my sister tonight and ask what she thinks, on a different subject I keep meaning to start " +
      "running again, maybe tomorrow morning before work, the journal app is coming along and I recorded this with it";
    const sentences = splitSentences(text);

    expect(sentences.length).toBeGreaterThanOrEqual(2);
    expect(sentences.every((s) => s.text.length <= MAX_CHARS)).toBe(true);
    for (const s of sentences) expect(text.slice(s.start_char, s.end_char)).toBe(s.text);
    expect(sentences.map((s) => s.text).join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", "")); // no words are lost
    expect(sentences.map((s) => s.paragraph_start)).toEqual([true, ...new Array(sentences.length - 1).fill(false)]);
  });

  test("empty text has no sentences", () => {
    expect(splitSentences("  \n ")).toEqual([]);
  });
});
