import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutboxDevice, OutboxItem } from "../src/lib/outbox/types";

// The outbox's sending rules, against a device held in memory and a server that
// is a stubbed fetch. "./device" and "./storage" are the names the app imports:
// the bundler picks the .web or .native file, so here they have to be stand-ins.

const fake = vi.hoisted(() => ({
  items: new Map<string, unknown>(),
  upload: undefined as unknown as (item: { id: string }, index: number, onProgress: (fraction: number) => void) => Promise<string | null>,
  elsewhere: undefined as undefined | ((id: string) => Promise<boolean>),
  putFails: false,
  appendChunk: undefined as unknown as (...args: unknown[]) => Promise<void>,
  removedKeys: [] as string[],
  file: { exists: true, size: 100, listed: true, listFails: false, uploadStatus: 200, uploadFails: false },
  recorder: null as unknown as { isRecording: boolean },
}));

vi.mock("react-native", () => ({ Platform: { OS: "web", select: (options: { default: unknown }) => options.default }, AppState: {} }));
vi.mock("./storage", () => ({
  tokens: { get: async () => null, set: async () => undefined, clear: async () => undefined },
  removeItem: async (name: string) => void fake.removedKeys.push(name),
  getItem: async () => null,
  setItem: async () => undefined,
}));
vi.mock("./device", () => ({
  device: {
    newId: () => "new-id",
    list: async () => [...fake.items.values()].map((item) => structuredClone(item)),
    get: async (id: string) => structuredClone(fake.items.get(id)),
    put: async (item: { id: string }) => {
      if (fake.putFails) throw new Error("The device is full.");
      fake.items.set(item.id, structuredClone(item));
    },
    remove: async (id: string) => {
      // As a database does, it takes a moment.
      await new Promise((resolve) => setTimeout(resolve, 0));
      fake.items.delete(id);
    },
    keep: async () => ({}),
    upload: (...args: Parameters<typeof fake.upload>) => fake.upload(...args),
    recordingElsewhere: async (id: string) => (await fake.elsewhere?.(id)) ?? false,
    watch: () => () => undefined,
  },
}));
vi.mock("../src/lib/outbox/device.web", async (original) => ({
  ...(await original<object>()),
  appendChunk: (...args: unknown[]) => fake.appendChunk(...args),
}));

vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("expo-network", () => ({}));
vi.mock("expo-file-system", () => {
  class Directory {
    constructor(..._parts: unknown[]) {}
    exists = true;
    list() {
      if (fake.file.listFails) throw new Error("Not permitted.");
      return fake.file.listed ? [new File("file:///documents", "outbox/a%200.m4a")] : [];
    }
  }
  class File {
    path: string;
    constructor(...parts: string[]) {
      this.path = parts.join("/");
    }
    get name() {
      return this.path.split("/").pop();
    }
    get parentDirectory() {
      return new Directory();
    }
    get exists() {
      return fake.file.exists;
    }
    get size() {
      return fake.file.size;
    }
    async upload() {
      if (fake.file.uploadFails) throw new Error("Unable to upload a file");
      return { status: fake.file.uploadStatus };
    }
  }
  return { Directory, File, Paths: { document: { uri: "file:///documents/" } } };
});
vi.mock("expo-audio", () => ({
  AudioQuality: {},
  IOSOutputFormat: {},
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  setAudioModeAsync: async () => undefined,
  AudioModule: {
    AudioRecorder: class {
      isRecording = false;
      uri = "file:///documents/ExpoAudio/new-id.m4a";
      async prepareToRecordAsync() {}
      record() {
        this.isRecording = true;
      }
      async stop() {
        this.isRecording = false;
      }
      release() {}
      addListener() {
        return { remove: () => undefined };
      }
      getStatus() {
        return {};
      }
    },
  },
}));

const item = (id: string, changes: Partial<OutboxItem> = {}): OutboxItem => ({
  id,
  createdAt: `2026-11-01T10:00:0${id.length}.000Z`,
  state: "waiting",
  kind: "voice",
  origin: "live",
  occurredOn: "2026-11-01",
  inputs: [{ kind: "audio", mime: "audio/mp4" }],
  ...changes,
});
const stored = (id: string) => fake.items.get(id) as OutboxItem | undefined;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** Answers POST /api/entries; everything else about the server is well. */
let answerEntry: (clientUid: string) => Response | Promise<Response>;
let posted: string[];

beforeEach(async () => {
  vi.resetModules();
  fake.items.clear();
  fake.upload = async () => "signed";
  fake.elsewhere = undefined;
  fake.putFails = false;
  fake.appendChunk = async () => undefined;
  fake.removedKeys = [];
  fake.file = { exists: true, size: 100, listed: true, listFails: false, uploadStatus: 200, uploadFails: false };
  posted = [];
  answerEntry = () => json(201, { entry: { id: 1 } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/session") return json(200, { state: "signed_in", csrf_token: "fake-csrf" });
    if (url === "/api/uploads") return json(201, { signed_id: "signed", direct_upload: { url: "https://bucket.invalid/put", headers: {} } });
    const uid = (JSON.parse(String(init.body)) as { client_uid: string }).client_uid;
    posted.push(uid);
    return answerEntry(uid);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const load = () => import("../src/lib/outbox/index");
const put = (...items: OutboxItem[]) => items.forEach((one) => fake.items.set(one.id, one));

describe("1. a recording running in another tab", () => {
  it("is left alone until that tab is done with it", async () => {
    put(item("a", { state: "recording" }));
    fake.elsewhere = async (id) => id === "a";
    const { flush } = await load();
    await flush();
    expect(posted).toEqual([]);
    expect(stored("a")?.state).toBe("recording");

    fake.elsewhere = async () => false;
    await flush();
    expect(posted).toEqual(["a"]);
  });

  it("is known by the lock its tab holds", async () => {
    const { device } = await vi.importActual<{ device: OutboxDevice }>("../src/lib/outbox/device.web");
    vi.stubGlobal("navigator", { locks: { query: async () => ({ held: [{ name: "second-self-recording-a" }] }) } });
    expect(await device.recordingElsewhere?.("a")).toBe(true);
    expect(await device.recordingElsewhere?.("b")).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(await device.recordingElsewhere?.("a")).toBe(false);
  });
});

describe("3. a capture file on the phone", () => {
  const upload = async () => {
    const { device } = await vi.importActual<{ device: OutboxDevice }>("../src/lib/outbox/device.native");
    return device.upload(item("a", { inputs: [{ kind: "audio", path: "outbox/a 0.m4a" }] }), 0, () => undefined);
  };

  it("is waited for when it is listed but cannot be read yet", async () => {
    fake.file = { ...fake.file, exists: false, size: 0 };
    await expect(upload()).rejects.toThrow("cannot be read yet");
  });

  it("is waited for when its folder cannot be listed", async () => {
    fake.file = { ...fake.file, exists: false, size: 0, listFails: true };
    await expect(upload()).rejects.toThrow();
  });

  it("is nothing captured only when it is gone or empty", async () => {
    fake.file = { ...fake.file, exists: false, size: 0, listed: false };
    expect(await upload()).toBeNull();
    fake.file = { ...fake.file, exists: true, size: 0, listed: true };
    expect(await upload()).toBeNull();
  });

  it("reports a refused upload with its status, and a lost connection as offline", async () => {
    fake.file.uploadStatus = 503;
    await expect(upload()).rejects.toMatchObject({ status: 503 });
    fake.file.uploadFails = true;
    await expect(upload()).rejects.toThrow("Can't reach the journal");
  });
});

describe("4. one item the server cannot take", () => {
  it("keeps waiting without blocking the ones after it", async () => {
    put(item("a"), item("bb"));
    answerEntry = (uid) => (uid === "a" ? json(500, { error: "error", message: "Broken." }) : json(201, { entry: { id: 2 } }));
    await (await load()).flush();
    expect(posted).toEqual(["a", "bb"]);
    expect(stored("a")?.state).toBe("waiting");
    expect(stored("bb")).toBeUndefined();
  });

  it("does not block them when only its upload is refused, and is not given up on", async () => {
    put(item("a"), item("bb"));
    const { flush } = await load();
    const { ApiError } = await import("../src/lib/api");
    fake.upload = async ({ id }) => {
      if (id === "a") throw new ApiError(404, "upload", "The upload did not finish.");
      return "signed";
    };
    await flush();
    expect(posted).toEqual(["bb"]);
    expect(stored("a")?.state).toBe("waiting");
  });

  it("stops at the first one when the server cannot be reached, or the session is over", async () => {
    put(item("a"), item("bb"));
    const { flush } = await load();
    answerEntry = () => Promise.reject(new TypeError("Failed to fetch"));
    await flush();
    expect(posted).toEqual(["a"]);
    answerEntry = () => json(401, { error: "signed_out", message: "Sign in to continue." });
    await flush();
    expect(posted).toEqual(["a", "a"]);
    expect([stored("a")?.state, stored("bb")?.state]).toEqual(["waiting", "waiting"]);
  });
});

/** Enough of XMLHttpRequest to send one file, driven by the test. */
class FakeXhr {
  static last: FakeXhr;
  status = 0;
  progress: (event: unknown) => void = () => undefined;
  onload = () => undefined;
  onerror = () => undefined;
  onabort = () => undefined;
  aborted = false;
  upload = { addEventListener: (_name: string, listener: (event: unknown) => void) => (this.progress = listener) };
  constructor() {
    FakeXhr.last = this;
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {
    this.aborted = true;
    this.onabort();
  }
}

/** Enough of IndexedDB: one stored chunk, and a commit that ends as told. */
function stubDatabase(end: "complete" | "abort") {
  const request = (result: unknown) => {
    const made: Record<string, unknown> = { result };
    queueMicrotask(() => (made.onsuccess as undefined | (() => void))?.());
    return made;
  };
  const rows = [{ input: 0, seq: 0, bytes: new ArrayBuffer(8) }];
  const objectStore = (transaction: unknown) => ({ transaction, put: () => request("key"), delete: () => request(undefined), index: () => ({ getAll: () => request(rows), getAllKeys: () => request(["key"]) }) });
  const transaction = () => {
    const tx: Record<string, unknown> = { objectStore: () => objectStore(tx), error: new Error("Quota exceeded.") };
    setTimeout(() => (tx[`on${end}`] as undefined | (() => void))?.(), 5);
    return tx;
  };
  vi.stubGlobal("indexedDB", { open: () => request({ transaction }) });
}

describe("2, 4 and 5. the browser's storage and uploads", () => {
  const real = () => vi.importActual<{ device: OutboxDevice; appendChunk: (id: string, input: number, seq: number, blob: Blob) => Promise<void> }>("../src/lib/outbox/device.web");
  const soon = (promise: Promise<unknown>) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, 100, "never settled"))]);

  it("counts a chunk or an item as kept only once it is committed", async () => {
    stubDatabase("abort");
    const { device, appendChunk } = await real();
    await expect(soon(appendChunk("a", 0, 0, new Blob(["x"])))).rejects.toThrow("Quota exceeded.");
    await expect(soon(device.put(item("a")))).rejects.toThrow("Quota exceeded.");
  });

  it("settles a removal that was aborted", async () => {
    stubDatabase("abort");
    const { device } = await real();
    await expect(soon(device.remove("a"))).rejects.toThrow("Quota exceeded.");
  });

  const startUpload = async () => {
    stubDatabase("complete");
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    FakeXhr.last = undefined as unknown as FakeXhr;
    const { device } = await real();
    const result = device.upload(item("a"), 0, () => undefined).then(
      (value) => value,
      (error: unknown) => error,
    );
    await vi.waitFor(() => expect(FakeXhr.last).toBeDefined());
    return result;
  };

  it("reports a refused upload with its status, and a lost connection as offline", async () => {
    const refused = startUpload();
    await vi.waitFor(() => expect(FakeXhr.last).toBeDefined());
    FakeXhr.last.status = 500;
    FakeXhr.last.onload();
    expect(await refused).toMatchObject({ status: 500 });

    const lost = startUpload();
    await vi.waitFor(() => expect(FakeXhr.last?.status).toBe(0));
    FakeXhr.last.onerror();
    expect(String(await lost)).toContain("Can't reach the journal");
  });

  it("gives up on an upload that has not moved for a minute, and not before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const result = startUpload();
    await vi.waitFor(() => expect(FakeXhr.last).toBeDefined());
    const xhr = FakeXhr.last;
    await vi.advanceTimersByTimeAsync(50_000);
    xhr.progress({ lengthComputable: true, loaded: 1, total: 8 });
    await vi.advanceTimersByTimeAsync(50_000);
    expect(xhr.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(xhr.aborted).toBe(true);
    expect(String(await result)).toContain("Can't reach the journal");
  });
});

describe("5. a request that hangs", () => {
  /** A fetch that never answers, or answers and never finishes its body. */
  const hang = (when: "answer" | "body") =>
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const aborted = new Promise<never>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
      return when === "answer" ? aborted : Promise.resolve({ ok: true, status: 200, json: () => aborted });
    });

  it.each(["answer", "body"] as const)("counts as offline after 30 seconds without its %s", async (when) => {
    vi.useFakeTimers();
    hang(when);
    const { api, OfflineError } = await import("../src/lib/api");
    let outcome: unknown = "pending";
    void api("/api/entries").catch((error: unknown) => (outcome = error));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome).toBeInstanceOf(OfflineError);
  });

  it("leaves no timer behind", async () => {
    vi.useFakeTimers();
    const { api } = await import("../src/lib/api");
    await api("/api/session");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("6. a capture thrown away while it is being sent", () => {
  it("is not posted when it goes during the upload, nor brought back by a late progress report", async () => {
    put(item("a"));
    const { flush, remove } = await load();
    fake.upload = async (_item, _index, onProgress) => {
      onProgress(0.5);
      await remove("a");
      return "signed";
    };
    await flush();
    expect(posted).toEqual([]);
    expect(stored("a")).toBeUndefined();
  });

  it("is not posted when it goes just before the post", async () => {
    // Its file is already in storage, so there is no upload to notice it at.
    put(item("a", { inputs: [{ kind: "audio", signedId: "signed" }] }));
    const { flush, remove, subscribe } = await load();
    let thrown = false;
    subscribe(() => {
      if (stored("a")?.state !== "sending" || thrown) return;
      thrown = true;
      void remove("a");
    });
    await flush();
    expect(thrown).toBe(true);
    expect(posted).toEqual([]);
  });
});

describe("7. a reply that is not the journal's", () => {
  it("does not count as saved", async () => {
    put(item("a"));
    answerEntry = () => new Response("<html>Sign in to this Wi-Fi</html>", { status: 200 });
    const { flush } = await load();
    await flush();
    expect(stored("a")?.state).toBe("waiting");
    answerEntry = () => json(201, { entry: { id: 7 } });
    await flush();
    expect(stored("a")).toBeUndefined();
  });
});

/** Enough of the browser to record: slices are handed over by the test. */
function stubBrowser(options: { locks?: boolean } = {}) {
  const held = new Set<string>();
  const track = { stop: vi.fn() };
  const recorders: FakeRecorder[] = [];
  class FakeRecorder extends EventTarget {
    static isTypeSupported = () => true;
    state = "inactive";
    mimeType = "audio/webm";
    constructor() {
      super();
      recorders.push(this);
    }
    start() {
      this.state = "recording";
    }
    slice() {
      this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["sound"]) }));
    }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.slice();
        this.dispatchEvent(new Event("stop"));
      });
    }
  }
  const locks = {
    request: async (name: string, work: () => Promise<void>) => {
      held.add(name);
      await work();
      held.delete(name);
    },
  };
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) }, ...(options.locks ? { locks } : {}) });
  return { held, track, recorders };
}

describe("1, 2, 6 and 8. recording in the browser", () => {
  const start = async () => (await import("../src/lib/recorder.web")).startRecording({ video: false });

  it("holds the recording's lock until it is queued", async () => {
    const { held } = stubBrowser({ locks: true });
    const recording = await start();
    expect([...held]).toEqual(["second-self-recording-new-id"]);
    await recording.stop();
    await vi.waitFor(() => expect(held.size).toBe(0));
    await vi.waitFor(() => expect(posted).toEqual(["new-id"]));
  });

  it("stops at the first slice that cannot be stored, and says so instead of sending it as whole", async () => {
    const { recorders } = stubBrowser();
    const kept: unknown[] = [];
    fake.appendChunk = async (_id, _input, seq) => {
      if (seq === 1) throw new Error("Quota exceeded.");
      kept.push(seq);
    };
    const recording = await start();
    recorders[0].slice();
    recorders[0].slice();
    const outcome = await Promise.race([recording.interrupted.then(() => "interrupted"), new Promise((resolve) => setTimeout(resolve, 200, "still recording"))]);
    expect(outcome).toBe("interrupted");
    expect(recorders[0].state).toBe("inactive");
    // Nothing is stored after the hole: what is kept plays from the start.
    expect(kept).toEqual([0]);
    expect(posted).toEqual([]);
    expect(stored("new-id")).toMatchObject({ state: "failed", error: expect.stringContaining("stopped early") });
  });

  it("still ends when the item cannot be updated either", async () => {
    const { recorders } = stubBrowser();
    fake.appendChunk = async () => Promise.reject(new Error("Quota exceeded."));
    const recording = await start();
    fake.putFails = true;
    recorders[0].slice();
    const outcome = await Promise.race([recording.interrupted.then(() => "interrupted"), new Promise((resolve) => setTimeout(resolve, 200, "still recording"))]);
    expect(outcome).toBe("interrupted");
    expect(stored("new-id")).toBeDefined();
  });

  it("removes a discarded recording before anything may send it", async () => {
    stubBrowser();
    await discardWatched(start);
  });

  it("lets go of the microphone when the recording cannot be listed", async () => {
    const { track, held } = stubBrowser({ locks: true });
    fake.putFails = true;
    await expect(start()).rejects.toThrow("The device is full.");
    expect(track.stop).toHaveBeenCalled();
    await vi.waitFor(() => expect(held.size).toBe(0));
  });
});

/** Discards a recording while something tries to send the outbox at every step. */
async function discardWatched(start: () => Promise<{ discard(): Promise<void> }>) {
  const recording = await start();
  const { flush } = await load();
  const discarding = recording.discard();
  let done = false;
  void discarding.then(() => (done = true));
  while (!done) {
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await flush();
  expect(posted).toEqual([]);
  expect(stored("new-id")).toBeUndefined();
}

describe("6. recording on the phone", () => {
  it("removes a discarded recording before anything may send it", async () => {
    const audio = await import("expo-audio");
    // The speaker is handed back while the recording is being thrown away.
    vi.spyOn(audio, "setAudioModeAsync").mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await discardWatched(async () => (await import("../src/lib/recorder.native")).startRecording({ video: false }));
  });

  it("queues a finished recording", async () => {
    const recording = await (await import("../src/lib/recorder.native")).startRecording({ video: false });
    await recording.stop();
    await vi.waitFor(() => expect(posted).toEqual(["new-id"]));
  });
});

describe("8. signing out with no connection", () => {
  it("still forgets that this device was signed in", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    await (await import("../src/lib/api")).signOut();
    expect(fake.removedKeys).toEqual(["draft", "signed-in"]);
  });
});
