import { describe, expect, it } from "vitest";
import { GO_WINDOW_MS, isPaletteKey, keyStep, PLACES, plainKey, rank, recentItems, remember, trimLead, type JumpItem, type KeyPress } from "../src/lib/quickJump";

const item = (label: string, also: string[] = []): JumpItem => ({ key: label, label, hint: "", href: "/", also });
const labels = (items: JumpItem[], query: string) => rank(items, query).map((one) => one.label);

describe("ranking", () => {
  it("puts a prefix before a word start before letters in order", () => {
    expect(labels([item("Dramatic man"), item("Uncle Dan"), item("Dana")], "dan")).toEqual(["Dana", "Uncle Dan", "Dramatic man"]);
  });

  it("leaves out what does not have the letters in order", () => {
    expect(labels([item("Dana"), item("Nadia")], "dn")).toEqual(["Dana"]);
    expect(labels([item("Dana")], "dana b")).toEqual([]);
  });

  it("ignores accents, case and spare spaces, on both sides", () => {
    expect(labels([item("Zoë Brontë")], "  zoe   BRO ")).toEqual(["Zoë Brontë"]);
    expect(labels([item("Zoe")], "zoë")).toEqual(["Zoe"]);
  });

  it("finds the words of a name in any order", () => {
    expect(labels([item("New decision"), item("Decisions")], "decision new")).toEqual(["New decision"]);
  });

  it("needs a word in the name for each word typed", () => {
    expect(labels([item("Dana")], "da da")).toEqual([]);
  });

  it("prefers letters that sit closer together, wherever they start", () => {
    expect(labels([item("Morning light near"), item("Album lane")], "mln")).toEqual(["Album lane", "Morning light near"]);
  });

  it("finds other names, after the same kind of match on the name itself", () => {
    expect(labels([item("Leila", ["Mum"]), item("Mumbai")], "mum")).toEqual(["Mumbai", "Leila"]);
    expect(labels([item("Leila", ["Mum"]), item("Big mumble")], "mum")).toEqual(["Leila", "Big mumble"]);
  });

  it("keeps the order given between equals, and nothing for no words", () => {
    expect(labels([item("Dan B"), item("Dan A")], "dan")).toEqual(["Dan B", "Dan A"]);
    expect(labels([item("Dana")], " ")).toEqual([]);
  });

  it("matches names in other scripts", () => {
    expect(labels([item("ליילה"), item("דנה כהן")], "כה")).toEqual(["דנה כהן"]);
  });

  it("stops at the limit", () => {
    expect(rank([item("a1"), item("a2"), item("a3")], "a", 2)).toHaveLength(2);
  });
});

describe("recent jumps", () => {
  it("keeps the latest first, once each, up to a limit", () => {
    expect(remember(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    const many = Array.from({ length: 30 }, (_, index) => String(index)).reduce<string[]>(remember, []);
    expect(many[0]).toBe("29");
    expect(many).toHaveLength(12);
  });

  it("shows only what still exists, and survives a spoiled value", () => {
    const items = [item("Dana"), item("Today")];
    expect(recentItems(items, '["gone","Today","Dana"]').map((one) => one.label)).toEqual(["Today", "Dana"]);
    expect(recentItems(items, "{nope")).toEqual([]);
    expect(recentItems(items, '{"a":1}')).toEqual([]);
    expect(recentItems(items, null)).toEqual([]);
  });
});

describe("keys", () => {
  const press = (key: string, more: Partial<KeyPress> = {}): KeyPress => ({ key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });

  it("opens on Cmd or Ctrl and K, and nothing near it", () => {
    expect(isPaletteKey(press("k", { metaKey: true }))).toBe(true);
    expect(isPaletteKey(press("K", { ctrlKey: true }))).toBe(true);
    expect(isPaletteKey(press("k"))).toBe(false);
    expect(isPaletteKey(press("k", { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isPaletteKey(press("j", { ctrlKey: true }))).toBe(false);
  });

  it("reads the key's place when the keyboard is in another script", () => {
    expect(isPaletteKey(press("ل", { code: "KeyK", metaKey: true }))).toBe(true);
    expect(plainKey(press("؟", { code: "Slash", shiftKey: true }))).toBe("?");
    expect(plainKey(press("é", { code: "Digit2" }))).toBeNull();
  });

  it("leaves shortcuts with a modifier, capitals and named keys alone", () => {
    expect(plainKey(press("n", { metaKey: true }))).toBeNull();
    expect(plainKey(press("N", { shiftKey: true }))).toBeNull();
    expect(plainKey(press("Enter"))).toBeNull();
    expect(plainKey(press("N"))).toBe("n"); // caps lock
    expect(plainKey(press("?", { shiftKey: true }))).toBe("?");
  });

  it("goes to a place on g then its letter", () => {
    const first = keyStep(null, "g", 1000);
    expect(first).toEqual({ since: 1000, action: null });
    expect(keyStep(first.since, "t", 1500)).toEqual({ since: null, action: { do: "place", key: "place:/today" } });
  });

  it("forgets the g after a while, or after a letter that goes nowhere", () => {
    expect(keyStep(1000, "t", 1001 + GO_WINDOW_MS)).toEqual({ since: null, action: null });
    expect(keyStep(1000, "z", 1100)).toEqual({ since: null, action: null });
    expect(keyStep(1000, "n", 1100)).toEqual({ since: null, action: null });
  });

  it("has single keys for search, a new entry and the list", () => {
    expect(keyStep(null, "/", 0).action).toEqual({ do: "search" });
    expect(keyStep(null, "n", 0).action).toEqual({ do: "new" });
    expect(keyStep(null, "?", 0).action).toEqual({ do: "keys" });
    expect(keyStep(null, "t", 0).action).toBeNull();
  });

  it("gives no letter to two places", () => {
    const keys = PLACES.flatMap((place) => place.go ?? []);
    expect(new Set(keys).size).toBe(keys.length);
    expect(PLACES.filter((place) => place.tab).every((place) => place.go)).toBe(true);
  });
});

describe("a passage's start", () => {
  it("brings the first hit near the front, cut between words", () => {
    const before = "We walked along the river for a long time and talked about nothing until ";
    const pieces = trimLead([{ text: before, hit: false }, { text: "Dana", hit: true }, { text: " laughed.", hit: false }], 20);
    expect(pieces).toEqual([{ text: "… nothing until ", hit: false }, { text: "Dana", hit: true }, { text: " laughed.", hit: false }]);
  });

  it("leaves a short start, and a passage found by meaning, as they are", () => {
    const short = [{ text: "With ", hit: false }, { text: "Dana", hit: true }];
    expect(trimLead(short, 20)).toEqual(short);
    const none = [{ text: "A long passage that has no hit in it at all", hit: false }];
    expect(trimLead(none, 20)).toEqual(none);
  });

  it("never cuts a character in half", () => {
    const [lead] = trimLead([{ text: "😀".repeat(20), hit: false }, { text: "x", hit: true }], 5);
    expect(lead!.text).toBe("… 😀😀");
  });
});
