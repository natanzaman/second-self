import type { ImportResponse, JournalImport } from "@second-self/shared";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import os from "node:os";
import { Readable } from "node:stream";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { ai } from "../src/ai";
import { runBackup } from "../src/backup";
import { config, loadConfig, resetConfig } from "../src/config";
import { db } from "../src/db";
import { createEntity } from "../src/domain/extraction";
import { signedId } from "../src/domain/files";
import { sweepAbandonedUploads } from "../src/domain/upload-cleanup";
import * as display from "../src/imports/display";
import * as reading from "../src/imports/reading";
import * as pipeline from "../src/pipeline";
import { importHandlers } from "../src/imports/jobs";
import { PgBossQueue, RETRY_LIMIT } from "../src/pipeline/queue";
import { storage } from "../src/storage";
import { LocalStorage } from "../src/storage/local";
import { S3Storage } from "../src/storage/s3";
import { type Client, assetsOf, client, count, createOwner, textEntry } from "./support/helpers";
import { appleZip, dayOneEntry, dayOneZip, makeZip } from "./support/import-zips";
import { mediaFiles } from "./support/media-files";
import { S3StandIn } from "./support/s3-standin";
import { queue } from "./support/setup";

// Bringing in an old journal: the zip arrives by a real upload, is looked
// through, and becomes entries, whatever goes wrong on the way.

const SECRET = "The words nobody else may ever see";
const GB = 1024 ** 3;
const local = () => storage() as LocalStorage;

let api: Client;
beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
});
afterEach(() => vi.restoreAllMocks());

const uuid = (n: number) => `ENTRY${String(n).padStart(27, "0")}`;
/** `n` entries of one day each, from 2019-01-01, with the media given by entry number. */
const diary = (n: number, photos: Record<number, string> = {}) =>
  dayOneZip(
    {
      Journal: Array.from({ length: n }, (_, i) =>
        dayOneEntry({ uuid: uuid(i + 1), creationDate: `2019-01-${String(i + 1).padStart(2, "0")}T10:00:00Z`, text: `Day ${i + 1}.`, ...(photos[i + 1] ? { photos: [{ md5: `pic${i + 1}`, type: "jpeg" }] } : {}) }),
      ),
    },
    Object.fromEntries(Object.entries(photos).map(([i, bytes]) => [`photos/pic${i}.jpeg`, bytes])),
  );

async function begin(zip: Buffer, filename = "export.zip") {
  const created = await api.post("/api/imports", { filename, byte_size: zip.length });
  expect(created.status).toBe(201);
  const target = created.json.direct_upload;
  const send = (payload: Buffer | Readable = zip) => api.app.inject({ method: "PUT", url: new URL(target.url).pathname, headers: target.headers, payload });
  return { id: created.json.import.id as number, send };
}
async function upload(zip: Buffer): Promise<number> {
  const { id, send } = await begin(zip);
  expect((await send()).statusCode).toBe(204);
  return id;
}
const ask = (id: number, what: string) => api.post<ImportResponse>(`/api/imports/${id}/${what}`);
const look = async (id: number): Promise<JournalImport> => (await api.get(`/api/imports/${id}`)).json.import;
async function run(id: number, what: "scan" | "save", retry = true): Promise<JournalImport> {
  expect((await ask(id, what)).status).toBe(202);
  await queue.drain({ retry });
  return look(id);
}
async function bring(zip: Buffer): Promise<JournalImport> {
  const id = await upload(zip);
  expect((await run(id, "scan")).status).toBe("scanned");
  return run(id, "save");
}
const entries = () => db().selectFrom("entries").selectAll().orderBy("occurred_on").orderBy("id").execute();
const files = () => db().selectFrom("files").selectAll().orderBy("id").execute();
const zips = async () => (await files()).filter((file) => file.role === "import_zip");
const items = (id: number) => db().selectFrom("import_items").selectAll().where("import_id", "=", id).orderBy("position").execute();
const onDisk = () => {
  const { root } = config().storage;
  return existsSync(root) ? readdirSync(root, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => one.name).sort() : [];
};
/** Every object has its row, every row its object, and no copy is left in the temporary folder. */
async function nothingLeaked() {
  expect(onDisk()).toEqual((await files()).map((file) => file.key).sort());
  expect(readdirSync(os.tmpdir()).filter((name) => /^second-self-import-[0-9a-f]{12}$/.test(name))).toEqual([]);
}
const failing = (code: string) => Object.assign(new Error(SECRET), { code, syscall: "write" });
/** The process dies here: the attempt is stopped, and nothing it would do next happens. */
const die = (): never => {
  queue.stoppers.at(-1)!.abort(new Error("killed"));
  throw new Error("killed");
};
const eventually = async (check: () => boolean) => {
  for (let i = 0; i < 300 && !check(); i += 1) await new Promise((done) => setTimeout(done, 10));
  expect(check()).toBe(true);
};

describe("the whole way", () => {
  test("a Day One export becomes entries, with no model asked and the zip gone at the end", async () => {
    const calls: string[] = [];
    const refuse = (what: string) => async () => {
      calls.push(what);
      throw new Error("A model was asked");
    };
    const model = { provider: "fake", model: "fake", maxDistance: 1, transcribe: refuse("speech"), readHandwriting: refuse("vision"), json: refuse("llm"), embed: refuse("embedding") };
    const put = vi.spyOn(display, "addDisplayCopy");
    const tone = readFileSync(mediaFiles.tone());
    const zip = dayOneZip(
      {
        Journal: [
          dayOneEntry({
            uuid: uuid(1),
            creationDate: "2019-05-04T22:30:00Z",
            timeZone: "Asia/Tokyo",
            text: "By the harbour\\.",
            tags: ["travel"],
            starred: true,
            location: { placeName: "Pier 4", country: "Japan" },
            photos: [{ md5: "aa", type: "heic", orderInEntry: 2, filename: "IMG_1.HEIC" }],
            audios: [{ md5: "bb", orderInEntry: 1 }],
            videos: [{ md5: "cc", orderInEntry: 3, duration: 7.5 }],
            pdfAttachments: [{ md5: "dd", filename: "ticket.pdf" }],
          }),
          dayOneEntry({ uuid: uuid(2), creationDate: "2020-01-02T10:00:00Z", text: "", photos: [{ md5: "ee" }] }),
          dayOneEntry({ uuid: uuid(3), creationDate: "nonsense", text: "No day." }),
        ],
      },
      { "photos/aa.heic": "heic bytes", "audios/bb.m4a": tone, "videos/cc.mov": "film", "pdfs/dd.pdf": "pdf", "photos/ee.png": "png bytes" },
    );
    await ai.with({ llm: model, speech_to_text: model, vision: model, embedding: model } as unknown as Parameters<typeof ai.with>[0], async () => {
      const id = await upload(zip);
      expect((await api.get("/api/imports")).json.imports).toEqual([]);
      const started = await ask(id, "scan");
      expect([started.status, started.json.import.status]).toEqual([202, "scanning"]);
      await queue.drain();
      const scanned = await look(id);
      expect(scanned).toMatchObject({ source: "day_one", status: "scanned", status_detail: null, saved: 0, failed: 0, reading: null });
      expect(scanned.found).toMatchObject({ entries: 2, first_on: "2019-05-05", last_on: "2020-01-02", photos: 2, recordings: 1, films: 1, file_bytes: 23 + tone.length, already_here: 0, left_out: 2 });
      expect(scanned.found!.notes).toEqual([
        { occurred_on: null, what: "No day.", why: "Its date could not be read" },
        { occurred_on: "2019-05-05", what: "By the harbour.", why: "ticket.pdf: PDFs cannot come in" },
      ]);
      expect(scanned.found!.samples).toEqual([{ occurred_on: "2019-05-05", text: "By the harbour.", photos: 1, recordings: 1, films: 1 }]);
      expect(scanned.found!.room_bytes).toBeGreaterThan(0);
      expect([await count("entries"), (await zips()).length]).toEqual([0, 1]);

      const done = await run(id, "save");
      expect(done).toMatchObject({ status: "saved", saved: 2, failed: 0 });
    });
    expect(calls).toEqual([]);

    const [first, second] = await entries();
    expect(first).toMatchObject({ kind: "text", origin: "imported", ai_mode: "off", status: "ready", client_uid: `dayone:${uuid(1)}`, occurred_on: "2019-05-05", preview: "By the harbour." });
    expect(first!.occurred_at!.toISOString()).toBe("2019-05-04T22:30:00.000Z");
    expect(second).toMatchObject({ kind: "photo", occurred_on: "2020-01-02", status: "ready" });
    const assets = await assetsOf(first!);
    expect(assets.map((one) => [one.kind, one.role, one.position, one.client_uid])).toEqual([["text", "original", 0, null], ["audio", "original", 1, null], ["image", "original", 2, null], ["video", "original", 3, null]]);
    // The recording's own length is measured; the film's is Day One's.
    expect([Math.round(assets[1]!.duration_ms! / 1000), assets[2]!.duration_ms, assets[3]!.duration_ms]).toEqual([2, null, 7500]);
    const heic = (await files()).find((file) => file.content_type === "image/heic")!;
    expect(heic).toMatchObject({ role: "original", filename: "IMG_1.heic", byte_size: 10, asset_id: assets[2]!.id });
    expect(readFileSync(local().pathFor(heic.key), "utf8")).toBe("heic bytes");
    expect(put.mock.calls.map(([asset, original]) => [asset, original])).toEqual([[assets[2]!.id, { key: heic.key, filename: "IMG_1.heic", content_type: "image/heic" }]]);
    expect((await items(1))[0]!.source).toMatchObject({ uuid: uuid(1), _import: { place: "Pier 4, Japan", tags: ["travel"], starred: true, left_out: ["ticket.pdf"] } });
    expect((await files()).length).toBe(4);
    expect(await zips()).toEqual([]);
    await nothingLeaked();
  });

  test("an Apple Journal export too, dated where the owner lives", async () => {
    await db().updateTable("users").set({ time_zone: "Asia/Jerusalem" }).execute();
    const done = await bring(appleZip([{ file: "2024-08-28.html", header: "Wednesday, August 28, 2024", title: "At last", paragraphs: ["We swam."], show: ["a.jpg"] }], { "a.jpg": "jpeg" }));
    expect(done).toMatchObject({ source: "apple_journal", status: "saved", saved: 1 });
    const [entry] = await entries();
    expect(entry).toMatchObject({ occurred_on: "2024-08-28", occurred_at: null, preview: "At last We swam.", status: "ready", origin: "imported" });
    expect((await assetsOf(entry!)).map((one) => one.kind)).toEqual(["text", "image"]);
    await nothingLeaked();
  });

  test("samples are the first, the middle and the last by day, among those with words", async () => {
    const id = await upload(diary(5));
    expect((await run(id, "scan")).found!.samples.map((one) => one.text)).toEqual(["Day 1.", "Day 3.", "Day 5."]);
  });

  test("on the real queue, where a job may be taken before its request is answered", async () => {
    const real = new PgBossQueue(config().databaseUrl, { concurrency: 2, pollingIntervalSeconds: 0.5 });
    try {
      await real.work({ ...pipeline.pipelineHandlers(), ...importHandlers() });
      pipeline.setQueue(real);
      const id = await upload(diary(3, { 2: "two" }));
      const until = async (check: () => Promise<boolean>) => {
        for (let i = 0; i < 250 && !(await check()); i += 1) await new Promise((done) => setTimeout(done, 100));
        expect(await check()).toBe(true);
      };
      await ask(id, "scan");
      await until(async () => (await look(id)).status === "scanned");
      await ask(id, "save");
      await until(async () => (await look(id)).status === "saved" && (await entries()).every((entry) => entry.status === "ready"));
      expect((await look(id)).saved).toBe(3);
      await until(async () => (await zips()).length === 0);
      await nothingLeaked();
    } finally {
      pipeline.setQueue(queue);
      await real.stop();
    }
  });

  test("its jobs and its entries wait behind an entry just captured", async () => {
    const id = await upload(diary(1));
    await ask(id, "scan");
    expect(queue.ready.map((job) => [job.name, job.background])).toEqual([["imports.scan", true]]);
    await queue.drain();
    await ask(id, "save");
    await queue.drainOne();
    expect(queue.ready.map((job) => job.background)).toEqual([true]);
  });
});

describe("no entry twice", () => {
  test("the same export again brings in nothing, and leaves an archived entry archived", async () => {
    await bring(diary(3));
    await db().updateTable("entries").set({ archived_at: new Date() }).where("client_uid", "=", `dayone:${uuid(1)}`).execute();
    const id = await upload(diary(4));
    expect((await run(id, "scan")).found).toMatchObject({ entries: 1, already_here: 3, first_on: "2019-01-04", left_out: 0 });
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 1 });
    expect((await entries()).map((entry) => entry.archived_at !== null)).toEqual([true, false, false, false]);
    // What was already here is not this import's to undo.
    expect((await ask(id, "undo")).status).toBe(200);
    expect((await entries()).map((entry) => entry.archived_at !== null)).toEqual([true, false, false, true]);
  });

  test("one entry in two journals of an export comes in once, and is noted", async () => {
    const entry = dayOneEntry({ uuid: uuid(1), text: "Twice." });
    const id = await upload(dayOneZip({ Home: [entry], Travel: [entry] }));
    const { found } = await run(id, "scan");
    expect(found).toMatchObject({ entries: 1, left_out: 1 });
    expect(found!.notes).toEqual([{ occurred_on: "2019-05-04", what: "Twice.", why: "It is in this export twice, and comes in once" }]);
    expect((await run(id, "save")).saved).toBe(1);
  });

  test("an entry that arrives between the scan and the save counts as already here, and its copies go", async () => {
    const id = await upload(diary(2, { 1: "one", 2: "two" }));
    await run(id, "scan");
    // At the worst moment: after the first entry's file is copied, before it is saved.
    const put = local().put.bind(local());
    vi.spyOn(local(), "put").mockImplementationOnce(async (...args) => {
      await put(...args);
      await db().insertInto("entries").values({ kind: "text", occurred_on: "2019-01-01", client_uid: `dayone:${uuid(1)}` }).execute();
    });
    const done = await run(id, "save");
    expect(done).toMatchObject({ status: "saved", saved: 1, failed: 0, found: { entries: 1, already_here: 1 } });
    expect(await count("entries")).toBe(2);
    await nothingLeaked();
  });
});

describe("killed and run again", () => {
  const whole = async (id: number, n: number) => {
    expect(await look(id)).toMatchObject({ status: "saved", saved: n, failed: 0 });
    const all = await entries();
    expect(all.map((entry) => [entry.client_uid, entry.status])).toEqual(Array.from({ length: n }, (_, i) => [`dayone:${uuid(i + 1)}`, "ready"]));
    expect((await files()).map((file) => file.role)).toEqual(Array.from({ length: n }, () => "original"));
    await nothingLeaked();
  };
  const PHOTOS = { 1: "one", 2: "two", 3: "three" };

  const stages: [string, () => void][] = [
    ["before its file is copied", () => void vi.spyOn(local(), "put").mockImplementationOnce(async () => die())],
    [
      "with its file half copied",
      () => {
        vi.spyOn(local(), "put").mockImplementationOnce(async (key, source, type) => {
          await LocalStorage.prototype.put.call(local(), key, source, type);
          const { truncate } = await import("node:fs/promises");
          await truncate(local().pathFor(key), 1);
          die();
        });
      },
    ],
    [
      "after its file is copied, before it is saved",
      () => {
        vi.spyOn(local(), "put").mockImplementationOnce(async (key, source, type) => {
          await LocalStorage.prototype.put.call(local(), key, source, type);
          die();
        });
      },
    ],
    ["after it is saved, before it is queued", () => void vi.spyOn(queue, "send").mockImplementationOnce(async () => die())],
  ];
  test.each(stages)("%s", async (_name, arrange) => {
    const id = await upload(diary(3, PHOTOS));
    await run(id, "scan");
    expect((await ask(id, "save")).status).toBe(202);
    arrange();
    await queue.drain();
    expect(queue.errors).toHaveLength(1);
    expect((await look(id)).status).toBe("saving");
    expect(await zips()).toHaveLength(1);
    await queue.drain({ retry: true });
    await whole(id, 3);
  });

  test("an entry the clean-up marked failed because it was never queued is still queued", async () => {
    const id = await upload(diary(1));
    await run(id, "scan");
    await ask(id, "save");
    vi.spyOn(queue, "send").mockImplementationOnce(async () => die());
    await queue.drain();
    await db().updateTable("entries").set({ status: "failed", status_detail: pipeline.STOPPED }).execute();
    await queue.drain({ retry: true });
    expect((await entries())[0]).toMatchObject({ status: "ready", status_detail: null });
  });

  test("before the zip is removed: the hourly clean-up removes it", async () => {
    const id = await upload(diary(1));
    await run(id, "scan");
    vi.spyOn(local(), "discardImportZip").mockRejectedValueOnce(failing("EIO"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await run(id, "save")).status).toBe("saved");
    expect(await zips()).toHaveLength(1);
    expect((await sweepAbandonedUploads()).zips).toBe(1);
    expect(await zips()).toEqual([]);
    await nothingLeaked();
  });

  test("a scan broken off half way starts over", async () => {
    const id = await upload(diary(3));
    await ask(id, "scan");
    vi.spyOn(local(), "freeBytes").mockImplementationOnce(async () => die());
    await queue.drain();
    expect([(await look(id)).status, (await items(id)).length]).toEqual(["scanning", 3]);
    await queue.drain({ retry: true });
    expect(await look(id)).toMatchObject({ status: "scanned", found: { entries: 3 } });
  });

  test("a job whose tries have run out leaves the import failed, its copies gone, and able to carry on", async () => {
    const id = await upload(diary(3, PHOTOS));
    await run(id, "scan");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const put = vi.spyOn(local(), "put").mockImplementation(async (key, source, type) => {
      if (readFileSync(source, "utf8") === "one") return LocalStorage.prototype.put.call(local(), key, source, type);
      throw failing("EIO");
    });
    const failed = await run(id, "save");
    expect(put).toHaveBeenCalledTimes(1 + RETRY_LIMIT + 1);
    expect(failed).toMatchObject({ status: "failed", saved: 1, failed: 0, status_detail: "Saving stopped unexpectedly. What is saved stays. Save again to carry on." });
    expect(log.mock.calls.join()).not.toContain(SECRET);
    expect(queue.errors.map((error) => error.message).join()).not.toContain(SECRET);
    await nothingLeaked();
    put.mockRestore();
    await run(id, "save");
    await whole(id, 3);
  });

  test("an import whose job is gone for good can be asked for again", async () => {
    const id = await upload(diary(1));
    await ask(id, "scan");
    queue.clear();
    const other = await upload(diary(2));
    expect((await ask(other, "scan")).status).toBe(409);
    await db().updateTable("imports").set({ updated_at: new Date(Date.now() - 31 * 60_000) }).where("id", "=", id).execute();
    expect((await ask(other, "scan")).status).toBe(202);
    expect(await look(id)).toMatchObject({ status: "failed", found: null });
  });
});

describe("one at a time", () => {
  test("a second import waits with a sentence, and asking twice queues once", async () => {
    const [one, two] = [await upload(diary(1)), await upload(diary(2))];
    await ask(one, "scan");
    expect((await ask(one, "scan")).status).toBe(202);
    expect(queue.ready).toHaveLength(1);
    const refused = await ask(two, "scan");
    expect([refused.status, (refused.json as any).message]).toEqual([409, "Another import is being worked on. Wait until it has finished, then try again."]);
    await queue.drain();
    expect((await ask(two, "scan")).status).toBe(202);
  });

  test("two asked at the same moment: one starts", async () => {
    const [one, two] = [await upload(diary(1)), await upload(diary(2))];
    const answers = await Promise.all([ask(one, "scan"), ask(two, "scan")]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([202, 409]);
  });

  test("what cannot be asked for now is refused", async () => {
    const id = await upload(diary(1));
    expect((await ask(id, "save")).status).toBe(409);
    expect((await ask(id, "undo")).status).toBe(409);
    await run(id, "scan");
    expect((await ask(id, "scan")).status).toBe(409);
    await run(id, "save");
    expect((await ask(id, "save")).status).toBe(409);
    expect((await ask(id, "scan")).status).toBe(409);
    expect((await ask(999, "scan")).status).toBe(404);
  });
});

describe("a zip that cannot come in", () => {
  test("says why, in a sentence, and may be looked through again", async () => {
    const id = await upload(makeZip([{ name: "notes.txt", data: "hello" }]));
    expect(await run(id, "scan")).toMatchObject({ status: "failed", found: null, source: null, status_detail: "This zip holds plain text, Markdown, XML or PDF files. If it came from Day One, export again and choose JSON." });
    expect((await api.get("/api/imports")).json.imports).toHaveLength(1);
    expect((await ask(id, "scan")).status).toBe(202);
  });

  test("one that never arrived, and one that is no zip", async () => {
    const { id, send } = await begin(diary(1));
    expect(await run(id, "scan")).toMatchObject({ status: "failed", status_detail: "The zip did not arrive. Send it again." });
    await send();
    expect((await run(id, "scan")).status).toBe("scanned");
    const other = await upload(Buffer.from("not a zip at all"));
    expect((await run(other, "scan")).status_detail).toContain("This file is not a zip");
  });

  test("one too big is refused before it is sent", async () => {
    expect(await api.post("/api/imports", { filename: "a.zip", byte_size: 5 * GB })).toMatchObject({ status: 422 });
    vi.spyOn(local(), "freeBytes").mockResolvedValue(3 * GB);
    const refused = await api.post("/api/imports", { filename: "a.zip", byte_size: 3 * GB });
    expect([refused.status, refused.json.message]).toEqual([422, "That zip is 3.2 GB, and the server has only 2.1 GB to spare. Export a shorter range."]);
    expect(await api.post("/api/imports", { filename: "", byte_size: 5 })).toMatchObject({ status: 422, json: { message: "The zip needs its file name." } });
    expect([await count("files"), await db().selectFrom("imports").selectAll().execute()]).toEqual([0, []]);
  });

  test("trouble with the text never reaches the log or the queue", async () => {
    const said: unknown[] = [];
    for (const how of ["error", "warn", "info", "log"] as const) vi.spyOn(console, how).mockImplementation((...args) => void said.push(args));
    const id = await upload(dayOneZip({ Journal: [dayOneEntry({ text: SECRET })] }));
    vi.spyOn(local(), "freeBytes").mockRejectedValue(new Error(SECRET));
    expect(await run(id, "scan")).toMatchObject({ status: "failed", status_detail: "Looking through the zip stopped unexpectedly. Try again." });
    expect(said.length).toBeGreaterThan(0);
    expect(JSON.stringify(said) + queue.errors.map((error) => error.message).join()).not.toContain(SECRET);
  });
});

describe("room on the disk", () => {
  test("a save that does not fit is refused, and carries on once there is room", async () => {
    const id = await upload(diary(2, { 1: "x".repeat(5000) }));
    await run(id, "scan");
    const free = vi.spyOn(local(), "freeBytes").mockResolvedValue(GB + 4999);
    const refused = await run(id, "save");
    expect(refused).toMatchObject({ status: "failed", saved: 0 });
    expect(refused.found).not.toBeNull();
    expect(refused.status_detail).toMatch(/^The files with these entries need .* Make room, then save again\.$/);
    expect(await zips()).toHaveLength(1);
    free.mockResolvedValue(GB + 5000);
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 2 });
  });

  test("the JPEG made beside each HEIC photo needs room too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined); // they are no real pictures
    const [small, large] = ["x".repeat(5000), "y".repeat(800_000)];
    const photos = [{ md5: "small", type: "heic" }, { md5: "large", type: "heic" }];
    const id = await upload(dayOneZip({ Journal: [dayOneEntry({ uuid: uuid(1), text: "Two pictures.", photos })] }, { "photos/small.heic": small, "photos/large.heic": large }));
    const scanned = await run(id, "scan");
    const free = vi.spyOn(local(), "freeBytes").mockResolvedValue(GB + 805_000);
    expect(await run(id, "save")).toMatchObject({ status: "failed", saved: 0, status_detail: expect.stringMatching(/^The files with these entries need 2\.1 MB, /) });
    // As large again, and at least half a megabyte. The page is told the same sum, and the files' own size.
    expect(scanned.found).toMatchObject({ file_bytes: 805_000, needed_bytes: 805_000 + 500_000 + 800_000 });
    free.mockResolvedValue(GB + 2_105_000);
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 1 });
  });

  test("room made after the zip was looked through is seen", async () => {
    const id = await upload(diary(1, { 1: "x".repeat(5000) }));
    const free = vi.spyOn(local(), "freeBytes").mockResolvedValue(GB + 100);
    expect((await run(id, "scan")).found!.room_bytes).toBe(100);
    free.mockResolvedValue(GB + 9000);
    expect((await look(id)).found!.room_bytes).toBe(9000);
  });

  test("a disk that fills up part way stops with a sentence; no entry is given up", async () => {
    const id = await upload(diary(3, { 1: "one", 2: "two", 3: "three" }));
    await run(id, "scan");
    const put = vi.spyOn(local(), "put").mockImplementation(async (key, source, type) => {
      if (readFileSync(source, "utf8") === "one") return LocalStorage.prototype.put.call(local(), key, source, type);
      throw failing("ENOSPC");
    });
    for (let i = 0; i < 3; i += 1) {
      const stopped = await run(id, "save", false);
      expect(queue.retrying).toEqual([]);
      expect(stopped).toMatchObject({ status: "failed", saved: 1, failed: 0, status_detail: "The server's disk is full, so saving stopped. What is saved stays. Make room, then save again to carry on." });
      await nothingLeaked();
    }
    put.mockRestore();
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 3, found: { entries: 3, left_out: 0 } });
    await nothingLeaked();
  });
});

describe("what cannot be read or saved", () => {
  /** Two photos: one whole, one whose packed bytes make no sense. */
  const damaged = (text: string, both = false) => {
    const zip = makeZip([
      { name: "Journal.json", data: JSON.stringify({ entries: [dayOneEntry({ text, photos: [{ md5: "good", filename: "good.jpg" }, { md5: "bad", filename: "bad.jpg" }] })] }) },
      { name: "photos/good.jpeg", data: "g".repeat(400) },
      { name: "photos/bad.jpeg", data: "b".repeat(300) },
    ]);
    for (const letter of both ? ["g".repeat(400), "b".repeat(300)] : ["b".repeat(300)]) {
      const packed = deflateRawSync(Buffer.from(letter));
      zip.fill(0xff, zip.indexOf(packed), zip.indexOf(packed) + packed.length);
    }
    return zip;
  };

  test("a damaged picture is left out, and its entry comes in without it", async () => {
    const done = await bring(damaged("With two."));
    expect(done).toMatchObject({ status: "saved", saved: 1, found: { entries: 1, left_out: 1, notes: [{ occurred_on: "2019-05-04", what: "With two.", why: "bad.jpeg: The file is damaged" }] } });
    expect((await assetsOf((await entries())[0]!)).map((one) => one.kind)).toEqual(["text", "image"]);
    expect((await items(done.id))[0]!.source).toMatchObject({ _import: { left_out: ["bad.jpeg"] } });
    await nothingLeaked();
  });

  test("an entry of nothing but damaged pictures is left out whole", async () => {
    const done = await bring(damaged("", true));
    expect(done).toMatchObject({ status: "saved", saved: 0, failed: 0, found: { entries: 0, left_out: 1 } });
    expect([await count("entries"), await zips()]).toEqual([0, []]);
    await nothingLeaked();
  });

  test("one that fails may be tried again, once, with the zip kept until then", async () => {
    const id = await upload(diary(3, { 2: "two" }));
    await run(id, "scan");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const put = vi.spyOn(local(), "put").mockRejectedValue(new TypeError(SECRET));
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 2, failed: 1, found: { entries: 3, left_out: 0 } });
    expect(await zips()).toHaveLength(1);
    await sweepAbandonedUploads();
    expect(await zips()).toHaveLength(1);

    const again = await run(id, "save");
    expect(again).toMatchObject({ status: "saved", saved: 2, failed: 0, found: { entries: 2, left_out: 1, notes: [{ occurred_on: "2019-01-02", what: "Day 2.", why: "It could not be saved, twice" }] } });
    expect(await zips()).toEqual([]);
    expect(put).toHaveBeenCalledTimes(2);
    await nothingLeaked();
  });

  test("a second try that works", async () => {
    const id = await upload(diary(2, { 1: "one" }));
    await run(id, "scan");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(local(), "put").mockRejectedValueOnce(new TypeError("odd"));
    expect((await run(id, "save")).failed).toBe(1);
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 2, failed: 0 });
    await nothingLeaked();
  });
});

describe("forgetting an import", () => {
  const gone = async (id: number) => {
    expect((await api.delete(`/api/imports/${id}`)).json).toEqual({ removed: true });
    expect((await api.get(`/api/imports/${id}`)).status).toBe(404);
  };

  test("once looked through, before anything is saved: its zip goes with it", async () => {
    const id = await upload(diary(2));
    await run(id, "scan");
    await gone(id);
    expect([await files(), onDisk(), await items(id)]).toEqual([[], [], []]);
  });

  test("before its zip is sent: a zip sent all the same is cleared away", async () => {
    const { id, send } = await begin(diary(1));
    await gone(id);
    expect((await send()).statusCode).toBe(204);
    expect((await sweepAbandonedUploads()).zips).toBe(1);
    expect([await files(), onDisk()]).toEqual([[], []]);
  });

  test("while its zip is arriving", async () => {
    const zip = diary(1);
    const { id, send } = await begin(zip);
    const slow = new Readable({ read() {} });
    const sending = send(slow);
    slow.push(zip.subarray(0, 10));
    await eventually(() => onDisk().some((name) => name.endsWith(".part")));
    await gone(id);
    // The clean-up leaves a send under way alone, and takes what it brought.
    expect((await sweepAbandonedUploads()).zips).toBe(0);
    slow.push(zip.subarray(10));
    slow.push(null);
    await sending;
    expect((await sweepAbandonedUploads()).zips).toBe(1);
    expect([await files(), onDisk()]).toEqual([[], []]);
  });

  test("not while a job runs, and not once entries are saved", async () => {
    const id = await upload(diary(2, { 1: "one" }));
    await ask(id, "scan");
    expect((await api.delete(`/api/imports/${id}`)).status).toBe(409);
    await queue.drain();
    await ask(id, "save");
    expect((await api.delete(`/api/imports/${id}`)).status).toBe(409);
    await queue.drain();
    expect((await api.delete(`/api/imports/${id}`)).status).toBe(409);
    expect(await count("entries")).toBe(2);
  });

  test("copies a broken-off save left behind go too", async () => {
    const id = await upload(diary(1, { 1: "one" }));
    await run(id, "scan");
    await ask(id, "save");
    vi.spyOn(local(), "put").mockImplementationOnce(async (key, source, type) => {
      await LocalStorage.prototype.put.call(local(), key, source, type);
      die();
    });
    await queue.drain();
    expect(onDisk()).toHaveLength(2);
    await db().updateTable("imports").set({ status: "failed" }).execute();
    await gone(id);
    expect([await files(), onDisk()]).toEqual([[], []]);
  });
});

describe("undo and redo", () => {
  test("archive and bring back this import's entries, and no others", async () => {
    const done = await bring(diary(3));
    const mine = await textEntry("Mine.");
    const [byHand] = await entries();
    await api.patch(`/api/entries/${byHand!.id}`, { archived: true });
    const before = (await entries()).find((entry) => entry.id === byHand!.id)!.archived_at ?? new Date();
    await db().updateTable("entries").set({ archived_at: before }).where("id", "=", byHand!.id).execute();
    vi.spyOn(Date, "now").mockReturnValue(before.getTime()); // the very same millisecond
    const pause = vi.spyOn(reading, "pauseReading");

    const undone = (await ask(done.id, "undo")).json.import;
    expect(pause).toHaveBeenCalledTimes(1);
    expect([undone.undone_at !== null, undone.saved]).toEqual([true, 3]);
    const archived = async () => (await entries()).map((entry) => [entry.id, entry.archived_at !== null]);
    expect(await archived()).toEqual([[1, true], [2, true], [3, true], [mine.id, false]]);
    expect(new Set((await entries()).slice(1, 3).map((entry) => entry.archived_at!.toISOString()))).toEqual(new Set([undone.undone_at]));
    // Again changes nothing.
    expect((await ask(done.id, "undo")).json.import.undone_at).toBe(undone.undone_at);

    expect((await ask(done.id, "redo")).json.import.undone_at).toBeNull();
    expect(await archived()).toEqual([[1, true], [2, false], [3, false], [mine.id, false]]);
    expect((await ask(done.id, "redo")).status).toBe(200);
  });

  test("after an undo while they were being read, the pause says what is true", async () => {
    const done = await bring(diary(2));
    await db().updateTable("imports").set({ read_state: "reading", read_limit_usd: 1, read_started_at: new Date() }).where("id", "=", done.id).execute();
    await db().updateTable("import_items").set({ read_status: "waiting" }).where("import_id", "=", done.id).execute();
    expect((await ask(done.id, "undo")).json.import.reading).toMatchObject({ state: "paused", detail: "This import was undone." });
    expect((await ask(done.id, "redo")).json.import.reading).toMatchObject({ state: "paused", detail: "It stopped when this import was undone." });
    // Any other reason stands.
    await db().updateTable("imports").set({ read_detail: "You paused it." }).where("id", "=", done.id).execute();
    await ask(done.id, "undo");
    expect((await ask(done.id, "redo")).json.import.reading!.detail).toBe("You paused it.");
  });

  test("a person mentioned in them stops counting, and counts again", async () => {
    const done = await bring(diary(2));
    const maya = await createEntity({ kind: "person", name: "Maya" });
    for (const moment of await db().selectFrom("moments").selectAll().execute()) {
      await db().insertInto("mentions").values({ entity_id: maya.id, moment_id: moment.id, entry_id: moment.entry_id, surface: "Maya", quote: "Maya" }).execute();
    }
    const counted = async () => (await db().selectFrom("entities").select(["mention_count", "entry_count"]).executeTakeFirstOrThrow());
    await ask(done.id, "undo");
    expect(await counted()).toEqual({ mention_count: 0, entry_count: 0 });
    await ask(done.id, "redo");
    expect(await counted()).toEqual({ mention_count: 2, entry_count: 2 });
  });

  test("a save that stopped part way can be undone, and is not carried on until brought back", async () => {
    const id = await upload(diary(2, { 2: "two" }));
    await run(id, "scan");
    const put = vi.spyOn(local(), "put").mockRejectedValue(failing("ENOSPC"));
    expect(await run(id, "save")).toMatchObject({ status: "failed", saved: 1 });
    put.mockRestore();
    expect((await ask(id, "undo")).status).toBe(200);
    expect((await ask(id, "save")).status).toBe(409);
    await ask(id, "redo");
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 2 });
  });
});

describe("the zip is only ever a container", () => {
  test("/api/uploads still refuses one", async () => {
    const refused = await api.post("/api/uploads", { blob: { filename: "a.zip", byte_size: 10, content_type: "application/zip" } });
    expect(refused.status).toBe(422);
  });

  test("it can never become part of an entry, and its id is never given out", async () => {
    const zip = diary(1);
    const created = await api.post("/api/imports", { filename: "a.zip", byte_size: zip.length });
    expect(created.raw.toString()).not.toContain("signed_id");
    await api.app.inject({ method: "PUT", url: new URL(created.json.direct_upload.url).pathname, headers: created.json.direct_upload.headers, payload: zip });
    const [file] = await zips();
    const refused = await api.post("/api/entries", { inputs: [{ kind: "image", signed_id: signedId(file!) }] });
    expect([refused.status, await count("entries")]).toEqual([422, 0]);
  });

  test("no other file can be discarded as one", async () => {
    await bring(diary(1, { 1: "one" }));
    const [photo] = await files();
    await expect(storage().discardImportZip(photo!)).rejects.toThrow();
    await expect(storage().discardImportZip({ ...photo!, role: "import_zip" })).rejects.toThrow();
    await expect(storage().discardImportZip({ ...photo!, asset_id: null })).rejects.toThrow();
    expect(existsSync(local().pathFor(photo!.key))).toBe(true);
  });

  test("a copy is whole and synced before it has its name, since the zip goes after it", async () => {
    const key = "abcdefghijkl";
    const steps: string[] = [];
    const handle = await open(process.execPath, "r");
    await handle.close();
    vi.spyOn(Object.getPrototypeOf(handle) as { sync(): Promise<void> }, "sync").mockImplementation(async () => void steps.push(existsSync(local().pathFor(key)) ? "named" : "not named"));
    await storage().put(key, mediaFiles.tone(), "audio/mp4");
    expect(steps).toEqual(["not named", "named", "named", "named"]);
    expect(onDisk()).toEqual([key]);
  });

  test("nor can one in a bucket", async () => {
    const bucket = new S3Storage(loadConfig({ NODE_ENV: "test", S3_BUCKET: "b", S3_ENDPOINT: "http://127.0.0.1:9", S3_ACCESS_KEY_ID: "fake", S3_SECRET_ACCESS_KEY: "fake" }).storage);
    await expect(bucket.discardImportZip({ key: "abcdefgh", role: "original", asset_id: null })).rejects.toThrow("Only the zip of an import may be discarded");
    expect(await bucket.freeBytes()).toBeNull();
  });

  test("backups leave it out, and take the files that came from it", async () => {
    const standIn = new S3StandIn();
    await standIn.start();
    try {
      Object.assign(process.env, {
        BACKUP_S3_ENDPOINT: standIn.endpoint,
        BACKUP_S3_BUCKET: standIn.bucket,
        BACKUP_S3_ACCESS_KEY_ID: "fake",
        BACKUP_S3_SECRET_ACCESS_KEY: "fake",
        BACKUP_S3_FORCE_PATH_STYLE: "true",
        BACKUP_AGE_RECIPIENT: await identityToRecipient(await generateIdentity()),
      });
      resetConfig();
      await bring(diary(1, { 1: "one" }));
      await upload(diary(2));
      expect(await runBackup()).toMatchObject({ status: "succeeded", files_added: 1, files_skipped: 0 });
      const photo = (await files()).find((file) => file.role === "original")!;
      expect(standIn.keys("files/")).toEqual([`files/${photo.key}.age`]);
    } finally {
      for (const key of Object.keys(process.env)) if (key.startsWith("BACKUP_")) delete process.env[key];
      resetConfig();
      await standIn.stop();
    }
  });

  test("one left uploading for over two days is cleared away; one from yesterday is not", async () => {
    const [old, recent] = [await upload(diary(1)), await upload(diary(2))];
    await db().updateTable("imports").set({ created_at: new Date(Date.now() - 49 * 3600_000) }).where("id", "=", old).execute();
    await db().updateTable("imports").set({ created_at: new Date(Date.now() - 47 * 3600_000) }).where("id", "=", recent).execute();
    expect((await sweepAbandonedUploads()).zips).toBe(1);
    expect([(await api.get(`/api/imports/${old}`)).status, (await api.get(`/api/imports/${recent}`)).status]).toEqual([404, 200]);
    await nothingLeaked();
  });

  test("one still wanted is kept however old", async () => {
    const id = await upload(diary(1));
    await run(id, "scan");
    const old = new Date(Date.now() - 90 * 24 * 3600_000);
    await db().updateTable("imports").set({ created_at: old, updated_at: old }).execute();
    await db().updateTable("files").set({ created_at: old }).execute();
    expect((await sweepAbandonedUploads()).zips).toBe(0);
    expect(await run(id, "save")).toMatchObject({ status: "saved", saved: 1 });
  });
});

test("signed out, nothing answers", async () => {
  const stranger = await client();
  const answers = [
    await stranger.get("/api/imports"),
    await stranger.get("/api/imports/1"),
    await stranger.post("/api/imports", { filename: "a.zip", byte_size: 5 }),
    ...(await Promise.all(["scan", "save", "undo", "redo"].map((what) => stranger.post(`/api/imports/1/${what}`)))),
    await stranger.delete("/api/imports/1"),
  ];
  expect(answers.map((answer) => answer.status)).toEqual(answers.map(() => 401));
});
