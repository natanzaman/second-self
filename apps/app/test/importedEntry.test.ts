import type { EntryInput, ImportedFrom } from "@second-self/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ asked: [] as string[], opened: [] as string[] }));
vi.mock("expo-linking", () => ({ openURL: async (url: string) => void calls.opened.push(url) }));
vi.mock("../src/lib/api", () => ({
  absoluteUrl: (url: string) => `http://journal.test${url}`,
  api: async (path: string) => {
    calls.asked.push(path);
    return { url: "/api/files/fake", expires_at: "" };
  },
}));

import { additionLine, cameFrom, entryDoing, importPath, inputWords, isPhoto } from "../src/lib/importedEntry";
import * as native from "../src/lib/media.native";
import * as web from "../src/lib/media.web";

type Input = Pick<EntryInput, "kind" | "role" | "status" | "transcript">;
const input = (kind: Input["kind"], more: Partial<Input> = {}): Input => ({ kind, role: "original", status: "stored", transcript: null, ...more });
const transcript = { id: 1, text: "Words" } as NonNullable<EntryInput["transcript"]>;

describe("an input with no text", () => {
  it.each([undefined, "full"] as const)("is being read, as ever, when ai is %s", (ai) => {
    for (const status of ["processing", "ready"] as const) {
      expect(inputWords({ ai, status }, input("image"))).toEqual({ name: "Page", working: "Reading the page", note: null });
      expect(inputWords({ ai, status }, input("audio"))).toEqual({ name: "Recording", working: "Transcribing", note: null });
      expect(inputWords({ ai, status }, input("video"))).toEqual({ name: "Film", working: "Transcribing", note: null });
      expect(inputWords({ ai, status }, input("text"))).toEqual({ name: "Written", working: "Reading", note: null });
    }
  });

  it.each(["off", "quiet"] as const)("is just a photo when it is an imported picture (%s)", (ai) => {
    for (const status of ["processing", "ready"] as const) expect(inputWords({ ai, status }, input("image"))).toEqual({ name: "Photo", working: null, note: null });
  });

  it("says a stored recording or film is not transcribed", () => {
    for (const kind of ["audio", "video"] as const)
      for (const status of ["processing", "ready"] as const) expect(inputWords({ ai: "off", status }, input(kind))).toMatchObject({ working: null, note: "Not transcribed." });
  });

  it("is transcribed while an entry is read on request, and never works for ever", () => {
    expect(inputWords({ ai: "quiet", status: "processing" }, input("audio"))).toMatchObject({ working: "Transcribing", note: null });
    expect(inputWords({ ai: "quiet", status: "ready" }, input("audio"))).toMatchObject({ working: null, note: "Not transcribed." });
  });

  it("does not say imported writing is being read when no model reads it", () => {
    expect(inputWords({ ai: "off", status: "processing" }, input("text")).working).toBe("Getting ready");
    expect(inputWords({ ai: "quiet", status: "processing" }, input("text")).working).toBe("Reading");
  });

  it.each(["off", "quiet"] as const)("works as always when it was added later (%s)", (ai) => {
    expect(inputWords({ ai, status: "processing" }, input("image", { role: "addition" }))).toEqual({ name: "Page", working: "Reading the page", note: null });
    expect(inputWords({ ai, status: "processing" }, input("audio", { role: "addition" })).working).toBe("Transcribing");
    expect(isPhoto({ ai }, { kind: "image", role: "addition" })).toBe(false);
  });

  it("says nothing once it has its text or has failed", () => {
    for (const ai of ["full", "off", "quiet"] as const) {
      expect(inputWords({ ai, status: "ready" }, input("audio", { transcript }))).toEqual({ name: "Recording", working: null, note: null });
      expect(inputWords({ ai, status: "failed" }, input("audio", { status: "failed" }))).toEqual({ name: "Recording", working: null, note: null });
    }
  });
});

describe("an entry that is not ready", () => {
  it("is described by its kind when captured here", () => {
    expect(entryDoing({ kind: "photo", inputs: [] })).toBe("Reading the page");
    expect(entryDoing({ kind: "text", ai: "full", inputs: [] })).toBe("Reading");
    expect(entryDoing({ kind: "voice", ai: "full", inputs: [] })).toBe("Transcribing");
  });

  it("is described by what is really being done when imported", () => {
    expect(entryDoing({ kind: "photo", ai: "off", inputs: [input("image")] })).toBe("Getting ready");
    expect(entryDoing({ kind: "voice", ai: "off", inputs: [input("audio")] })).toBe("Getting ready");
    expect(entryDoing({ kind: "voice", ai: "off", inputs: [input("audio"), input("image", { role: "addition" })] })).toBe("Reading the page");
    expect(entryDoing({ kind: "photo", ai: "quiet", inputs: [input("image")] })).toBe("Reading");
    expect(entryDoing({ kind: "text", ai: "quiet", inputs: [input("text"), input("audio")] })).toBe("Transcribing");
  });
});

describe("where an entry came from", () => {
  const bare: ImportedFrom = { import_id: 4, source: "day_one", place: null, tags: [], starred: false, left_out: [] };

  it("names only what is there", () => {
    expect(cameFrom(bare)).toBe("From Day One.");
    expect(cameFrom({ ...bare, source: "apple_journal", starred: true })).toBe("From Apple Journal. Starred.");
  });

  it("gives place, tags, star and missing files in that order", () => {
    expect(cameFrom({ ...bare, place: "Lisbon, Portugal", tags: ["travel", "food"], starred: true, left_out: ["map.pdf", "b.pdf"] })).toBe(
      "From Day One. Lisbon, Portugal. Tagged travel, food. Starred. Could not come in: map.pdf, b.pdf.",
    );
  });

  it("opens the import page, at one import when asked", () => {
    expect(importPath()).toBe("/import");
    expect(importPath(4)).toBe("/import?id=4");
  });
});

it("does not promise that AI reads what is added to an unread entry", () => {
  expect(additionLine({ ai: "off" })).toContain("AI doesn't look for people or plans");
  for (const ai of [undefined, "full", "quiet"] as const) expect(additionLine({ ai })).toBe("Anything you add is read together with the original, as context.");
});

describe("the original file", () => {
  beforeEach(() => {
    calls.asked.length = 0;
    calls.opened.length = 0;
  });

  it("is asked for as a download on the phone, so a converted copy is never given in its place", async () => {
    await native.openOriginal(7);
    expect(calls.asked).toEqual(["/api/inputs/7/media/link?download=1"]);
    expect(calls.opened).toEqual(["http://journal.test/api/files/fake"]);
  });

  it("is asked for the same way in the browser", async () => {
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    await web.openOriginal(7);
    vi.unstubAllGlobals();
    expect(assign).toHaveBeenCalledWith("/api/inputs/7/media?download=1");
  });

  it("is not what a player or picture asks for", async () => {
    await native.mediaUrl(7);
    await native.mediaUrl(7, "audio");
    expect(calls.asked).toEqual(["/api/inputs/7/media/link", "/api/inputs/7/media/link?track=audio"]);
  });
});
