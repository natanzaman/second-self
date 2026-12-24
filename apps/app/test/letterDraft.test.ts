import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftKeeper } from "../src/lib/draftKeeper";

/** A stand-in for the phone's documents directory. */
const disk = vi.hoisted(() => ({ files: new Map<string, string>(), full: false, locked: false }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "docs" },
  File: class {
    constructor(_folder: string, readonly name: string) {}
    get exists() {
      return disk.files.has(this.name);
    }
    create() {
      disk.files.set(this.name, "");
    }
    delete() {
      disk.files.delete(this.name);
    }
    async write(text: string) {
      if (disk.full) throw new Error("full");
      disk.files.set(this.name, text);
    }
    async text() {
      if (disk.locked) throw new Error("locked");
      return disk.files.get(this.name);
    }
    moveSync(to: { name: string }) {
      disk.files.set(to.name, disk.files.get(this.name)!);
      disk.files.delete(this.name);
    }
  },
}));
const keychain = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => keychain.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void keychain.set(key, value),
  deleteItemAsync: async (key: string) => void keychain.delete(key),
}));

describe("the letter draft on the phone", () => {
  beforeEach(() => {
    disk.files.clear();
    keychain.clear();
    disk.full = disk.locked = false;
  });
  const load = async () => (await import("../src/lib/letterDraft.native")).letterDraft;

  it("is kept in a file, not the Keychain, and says it worked", async () => {
    const draft = await load();
    const long = "word ".repeat(5000);
    expect(await draft.keep(long)).toBe(true);
    expect(await draft.read()).toBe(long);
    expect(keychain.size).toBe(0);
    await draft.remove();
    expect(await draft.read()).toBeNull();
    expect(disk.files.size).toBe(0);
  });

  it("says when it could not be kept, and leaves the last good copy", async () => {
    const draft = await load();
    await draft.keep("first");
    disk.full = true;
    expect(await draft.keep("second")).toBe(false);
    expect(await draft.read()).toBe("first");
  });

  it("finds a copy left between two steps of a save, and one from before drafts were files", async () => {
    const draft = await load();
    keychain.set("secondself.letter-draft", "old");
    expect(await draft.read()).toBe("old");
    disk.files.set("letter-draft.next.json", "new");
    expect(await draft.read()).toBe("new");
  });

  it("does not call a draft it cannot read no draft", async () => {
    const draft = await load();
    await draft.keep("first");
    disk.locked = true;
    await expect(draft.read()).rejects.toThrow();
  });
});

describe("the letter draft in the browser", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("says whether it was kept", async () => {
    const { letterDraft } = await import("../src/lib/letterDraft.web");
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
    expect(await letterDraft.keep("hello")).toBe(true);
    expect(await letterDraft.read()).toBe("hello");
    vi.stubGlobal("localStorage", {
      setItem() {
        throw new Error("QuotaExceededError");
      },
    });
    expect(await letterDraft.keep("hello")).toBe(false);
  });
});

describe("keeping a draft while it is written", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setUp(works = true) {
    const store = { kept: null as string | null, writes: 0 };
    const told: boolean[] = [];
    const keeper = draftKeeper(
      {
        read: async () => store.kept,
        keep: async (text) => {
          store.writes++;
          if (works) store.kept = text;
          return works;
        },
        remove: async () => void (store.kept = null),
      },
      (ok) => told.push(ok),
    );
    return { store, told, keeper };
  }

  it("never keeps a sealed letter again, though it was typed a moment before", async () => {
    const { store, keeper } = setUp();
    keeper.soon("Dear me");
    await keeper.now("Dear me");
    await keeper.done();
    await vi.advanceTimersByTimeAsync(5000);
    await keeper.flush();
    expect(store).toEqual({ kept: null, writes: 1 });
  });

  it("keeps what is waiting at once when the app leaves the foreground", async () => {
    const { store, keeper } = setUp();
    keeper.soon("De");
    keeper.soon("Dear");
    await keeper.flush();
    expect(store).toEqual({ kept: "Dear", writes: 1 });
  });

  it("tells when it could not be kept", async () => {
    const { told, keeper } = setUp(false);
    keeper.soon("Dear me");
    await vi.advanceTimersByTimeAsync(400);
    expect(told).toEqual([false]);
    expect(await keeper.now("Dear me")).toBe(false);
  });
});
