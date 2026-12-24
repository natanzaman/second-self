import { describe, expect, it } from "vitest";
import { captureFile, INDEX_FILES, parseIndex, pickIndex, recoverOrphans, serializeIndex, stillToDelete, UNREADABLE, type StoredFile } from "../src/lib/outbox/recovery";
import type { OutboxItem } from "../src/lib/outbox/types";

const item = (id: string, paths: string[] = []): OutboxItem => ({
  id,
  createdAt: "2026-11-01T10:00:00.000Z",
  state: "waiting",
  kind: "voice",
  origin: "live",
  occurredOn: "2026-11-01",
  inputs: paths.map((path) => ({ kind: "audio", path })),
});

const file = (path: string, modifiedMs = Date.UTC(2026, 10, 2, 12), size = 100): StoredFile => ({ path, modifiedMs, size });

let counter = 0;
const newId = () => `fresh-${++counter}`;

describe("parseIndex", () => {
  it("reads a whole index", () => {
    // The first form was a bare list; it still reads.
    expect(parseIndex(JSON.stringify([item("a")]))).toEqual({ items: [item("a")], deleted: [] });
    expect(parseIndex("[]")).toEqual({ items: [], deleted: [] });
  });

  it("reads the files still to delete, and writes what it reads", () => {
    const state = { items: [item("a")], deleted: ["outbox/b-0.m4a"] };
    expect(parseIndex(serializeIndex(state))).toEqual(state);
    expect(parseIndex('{"items":[],"deleted":[3]}')).toBeNull();
  });

  it("refuses a missing, cut-short or foreign index instead of treating it as empty", () => {
    const whole = JSON.stringify([item("a"), item("b")]);
    expect(parseIndex(null)).toBeNull();
    expect(parseIndex("")).toBeNull();
    expect(parseIndex(whole.slice(0, whole.length - 7))).toBeNull();
    expect(parseIndex('{"id":"a"}')).toBeNull();
    expect(parseIndex('[{"id":"a"}]')).toBeNull();
  });
});

describe("pickIndex", () => {
  const good = JSON.stringify([item("a")]);
  const newer = JSON.stringify([item("a"), item("b")]);

  it("uses index.json when it reads", () => {
    expect(pickIndex({ current: good, next: newer, previous: "[]" })).toEqual({ items: [item("a")], deleted: [], damaged: false });
    // A copy it never needed does not have to be readable.
    expect(pickIndex({ current: good, next: UNREADABLE, previous: UNREADABLE })).toEqual({ items: [item("a")], deleted: [], damaged: false });
  });

  it("waits, rather than guessing, when a copy it needs could not be read", () => {
    expect(pickIndex({ current: UNREADABLE, next: null, previous: good })).toBeNull();
    expect(pickIndex({ current: "[{", next: UNREADABLE, previous: good })).toBeNull();
    expect(pickIndex({ current: "[{", next: null, previous: UNREADABLE })).toBeNull();
    expect(pickIndex({ current: null, next: null, previous: UNREADABLE })).toBeNull();
  });

  it("is an empty, undamaged outbox on a fresh install", () => {
    expect(pickIndex({ current: null, next: null, previous: null })).toEqual({ items: [], deleted: [], damaged: false });
  });

  it("takes the finished new copy when the swap was cut off before index.json was back", () => {
    expect(pickIndex({ current: null, next: newer, previous: good })).toEqual({ items: [item("a"), item("b")], deleted: [], damaged: true });
  });

  it("falls back to the previous good copy when index.json is cut short", () => {
    expect(pickIndex({ current: good.slice(0, 10), next: null, previous: good })).toEqual({ items: [item("a")], deleted: [], damaged: true });
    expect(pickIndex({ current: good.slice(0, 10), next: "[{", previous: good })).toEqual({ items: [item("a")], deleted: [], damaged: true });
  });

  it("reports damage when no copy reads, so the files are recovered", () => {
    expect(pickIndex({ current: "[{", next: null, previous: null })).toEqual({ items: [], deleted: [], damaged: true });
  });
});

describe("recoverOrphans", () => {
  it("leaves listed files and the index copies alone", () => {
    const items = [item("a", ["outbox/a-0.m4a"])];
    const files = [file("outbox/a-0.m4a"), ...INDEX_FILES.map((name) => file(`outbox/${name}`))];
    expect(recoverOrphans(items, files, newId)).toEqual([]);
  });

  it("rebuilds an unlisted outbox file as a new entry dated from the file", () => {
    const modified = new Date(2026, 10, 2, 23, 30); // local time
    const [recovered] = recoverOrphans([], [file("outbox/1f0c-aa-0.jpg", modified.getTime())], newId);
    expect(recovered).toEqual({
      id: "1f0c-aa",
      createdAt: modified.toISOString(),
      occurredAt: modified.toISOString(),
      occurredOn: "2026-11-02",
      state: "waiting",
      kind: "photo",
      origin: "live",
      inputs: [{ kind: "image", mime: "image/jpeg", name: "1f0c-aa-0.jpg", path: "outbox/1f0c-aa-0.jpg" }],
    });
  });

  it("groups an item's files in order and keeps its id, so a resend is not a duplicate", () => {
    const recovered = recoverOrphans(
      [],
      [file("outbox/x-1.png", Date.UTC(2026, 10, 3)), file("outbox/x-0.mov", Date.UTC(2026, 10, 2))],
      newId,
    );
    expect(recovered).toHaveLength(1);
    expect(recovered[0].id).toBe("x");
    expect(recovered[0].kind).toBe("video");
    expect(recovered[0].createdAt).toBe(new Date(Date.UTC(2026, 10, 2)).toISOString());
    expect(recovered[0].inputs.map((input) => [input.kind, input.path])).toEqual([
      ["video", "outbox/x-0.mov"],
      ["image", "outbox/x-1.png"],
    ]);
  });

  it("recovers a voice recording from the recorder's folder", () => {
    const [recovered] = recoverOrphans([], [file("ExpoAudio/rec-id.m4a"), file("Audio/other.m4a")], newId);
    expect(recovered).toMatchObject({ id: "rec-id", kind: "voice", inputs: [{ kind: "audio", mime: "audio/mp4", path: "ExpoAudio/rec-id.m4a" }] });
    expect(recoverOrphans([], [file("Audio/other.m4a")], newId)[0].id).toBe("other");
  });

  it("counts a listed path spelled differently as listed, so nothing is sent twice", () => {
    const items = [item("rec id", ["/ExpoAudio/rec%20id.m4a"]), item("b", ["Audio/b.m4a"])];
    expect(recoverOrphans(items, [file("ExpoAudio/rec id.m4a"), file("ExpoAudio/b.m4a")], newId)).toEqual([]);
  });

  it("gives a fresh id when the file's id is already taken by a listed item", () => {
    const [recovered] = recoverOrphans([item("a", ["outbox/a-0.m4a"])], [file("outbox/a-1.m4a")], newId);
    expect(recovered.id).toMatch(/^fresh-/);
    expect(recovered.inputs[0].path).toBe("outbox/a-1.m4a");
  });

  it("never drops a file it cannot name or type", () => {
    const recovered = recoverOrphans([], [file("outbox/odd name"), file("outbox/y-0.xyz")], newId);
    expect(recovered.map((r) => r.inputs[0].path).sort()).toEqual(["outbox/odd name", "outbox/y-0.xyz"]);
    for (const r of recovered) expect(r.inputs[0].kind).toBe("audio");
  });

  it("never brings back a file that was meant to be deleted", () => {
    const files = [file("outbox/a-0.m4a"), file("ExpoAudio/rec.m4a"), file("outbox/c-0.jpg")];
    const recovered = recoverOrphans([], files, newId, ["outbox/a-0.m4a", "/ExpoAudio/rec.m4a"]);
    expect(recovered.map((r) => r.id)).toEqual(["c"]);
  });

  it("skips empty files, which hold no capture", () => {
    expect(recoverOrphans([], [file("outbox/z-0.m4a", Date.now(), 0)], newId)).toEqual([]);
  });
});

describe("stillToDelete", () => {
  it("keeps only the files that are still on the phone", () => {
    expect(stillToDelete(["outbox/a-0.m4a", "/ExpoAudio/b.m4a", "outbox/gone-0.jpg"], [file("outbox/a-0.m4a"), file("ExpoAudio/b.m4a")])).toEqual([
      "outbox/a-0.m4a",
      "/ExpoAudio/b.m4a",
    ]);
  });
});

describe("captureFile", () => {
  it("is ready when it can be seen and has something in it", () => {
    expect(captureFile({ listed: true, exists: true, size: 5 })).toBe("ready");
    // Seen directly, whatever the listing made of its name.
    expect(captureFile({ listed: false, exists: true, size: 5 })).toBe("ready");
  });

  it("is unreadable, never gone, when the folder lists it but it cannot be seen", () => {
    expect(captureFile({ listed: true, exists: false, size: 0 })).toBe("unreadable");
  });

  it("is empty only when it is not in the folder, or is there with nothing in it", () => {
    expect(captureFile({ listed: false, exists: false, size: 0 })).toBe("empty");
    expect(captureFile({ listed: true, exists: true, size: 0 })).toBe("empty");
  });
});
