import { describe, expect, it } from "vitest";
import { shortQuote } from "../src/lib/quote";

describe("shortQuote", () => {
  it("leaves a short passage whole, with its spaces tidied", () => {
    expect(shortQuote("  I went\n\n for a  run ")).toBe("I went for a run");
    expect(shortQuote("a".repeat(110))).toBe("a".repeat(110));
  });

  it("cuts a long passage at the last space that fits", () => {
    expect(shortQuote(`${"a".repeat(100)} ${"b".repeat(50)}`)).toBe(`${"a".repeat(100)}…`);
  });

  it("cuts at the limit when the start holds no space", () => {
    expect(shortQuote("a".repeat(300))).toBe(`${"a".repeat(110)}…`);
    expect(shortQuote(`${"a".repeat(200)} and more`)).toBe(`${"a".repeat(110)}…`);
  });
});
