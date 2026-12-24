import { beforeEach, expect, it, vi } from "vitest";

// What signing out clears from the device besides the session: the unsent
// letter and, on the phone, the journal copies left in the cache folder.

const disk = vi.hoisted(() => ({ files: new Set<string>() }));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-device", () => ({}));
vi.mock("expo-notifications", () => ({}));
vi.mock("expo-sharing", () => ({}));
vi.mock("../src/lib/api", () => ({}));
vi.mock("../src/lib/storage.native", () => ({ getItem: async () => null, removeItem: async () => undefined }));
vi.mock("./storage", () => ({ getItem: async () => null, removeItem: async () => undefined }));
vi.mock("expo-file-system", () => {
  class File {
    constructor(
      readonly folder: string,
      readonly name: string,
    ) {}
    get exists() {
      return disk.files.has(`${this.folder}/${this.name}`);
    }
    delete() {
      disk.files.delete(`${this.folder}/${this.name}`);
    }
  }
  const inFolder = (folder: string) => [...disk.files].filter((path) => path.startsWith(`${folder}/`)).map((path) => new File(folder, path.slice(folder.length + 1)));
  return { File, Paths: { document: "documents", cache: { toString: () => "cache", list: () => inFolder("cache") } } };
});

beforeEach(() => vi.unstubAllGlobals());

it("clears the unsent letter, the exports and the books from the phone, and nothing else", async () => {
  disk.files = new Set(["documents/letter-draft.json", "documents/outbox.json", "cache/second-self-export-2026-12-24.zip", "cache/journal-2026-01-01-to-2026-12-24.html", "cache/picture.jpg"]);
  await (await import("../src/lib/thisDevice.native")).clearThisDevice();
  expect([...disk.files]).toEqual(["documents/outbox.json", "cache/picture.jpg"]);
});

it("clears the unsent letter from the browser", async () => {
  const kept = new Map([["second-self:letter-draft", "Dear me"]]);
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, removeItem: (key: string) => kept.delete(key) });
  await (await import("../src/lib/thisDevice.web")).clearThisDevice();
  expect(kept.size).toBe(0);
});
