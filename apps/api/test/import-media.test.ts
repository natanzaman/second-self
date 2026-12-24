import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../src/db";
import type { AssetRow, EntryRow, FileRow } from "../src/db/schema";
import { entryDetail, entrySummaries } from "../src/domain/present";
import { addDisplayCopy } from "../src/imports/display";
import { mediaLimits } from "../src/media";
import { storage } from "../src/storage";
import { Client, addAsset, attachFile, client, createOwner, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";

// Imported pictures: the JPEG made beside a HEIC original, where it is shown,
// and what an entry says of the export it came from.

const saved = { path: process.env.PATH, limits: { ...mediaLimits } };
let dir: string;
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "second-self-display-test-"));
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  process.env.PATH = saved.path;
  Object.assign(mediaLimits, saved.limits);
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function photo(file: string, type = "image/heic"): Promise<{ entry: EntryRow; asset: AssetRow; original: FileRow }> {
  const entry = await db().insertInto("entries").values({ kind: "photo", origin: "imported", occurred_on: "2019-06-02", ai_mode: "off" }).returningAll().executeTakeFirstOrThrow();
  const asset = await addAsset(entry, { kind: "image" });
  await attachFile(asset, file, type);
  return { entry, asset, original: (await filesOf(asset))[0]! };
}
const filesOf = (asset: AssetRow) => db().selectFrom("files").selectAll().where("asset_id", "=", asset.id).orderBy("id").execute();
const displays = async (asset: AssetRow) => (await filesOf(asset)).filter((file) => file.role === "display");

function sizeOf(jpeg: Buffer): number[] {
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  return [jpeg.readUInt16BE(frame + 7), jpeg.readUInt16BE(frame + 5)];
}

/** Stands in for heif-convert. */
async function standIn(script: string) {
  await writeFile(path.join(dir, "heif-convert"), `#!/bin/sh\n${script}\n`);
  await chmod(path.join(dir, "heif-convert"), 0o755);
  process.env.PATH = `${dir}:${saved.path}`;
}

describe("the JPEG made for showing", () => {
  test("is made once, at most 2200 pixels long, and leaves the original alone", async () => {
    const { asset, original } = await photo(mediaFiles.heif(), "image/heif");
    await addDisplayCopy(asset.id, original);
    await addDisplayCopy(asset.id, original);
    await Promise.all([addDisplayCopy(asset.id, original), addDisplayCopy(asset.id, original)]);

    const files = await filesOf(asset);
    expect(files.map((file) => file.role)).toEqual(["original", "display"]);
    expect(files[0]).toEqual(original);
    expect(files[1]).toMatchObject({ filename: "photo-3000x2000.jpg", content_type: "image/jpeg" });
    const jpeg = await storage().withLocalFile(files[1]!.key, (file) => readFile(file));
    expect(jpeg.length).toBe(files[1]!.byte_size);
    expect(sizeOf(jpeg)).toEqual([2200, 1466]);
    expect(await storage().withLocalFile(original.key, (file) => readFile(file))).toEqual(await readFile(mediaFiles.heif()));
    expect(errors).not.toHaveBeenCalled();
  });

  test("does not enlarge a small one", async () => {
    const { asset, original } = await photo(mediaFiles.heif(120, 160), "image/heif");
    await addDisplayCopy(asset.id, original);
    const [copy] = await displays(asset);
    expect(sizeOf(await storage().withLocalFile(copy!.key, (file) => readFile(file)))).toEqual([120, 160]);
  });

  // On Ubuntu the HEVC decoder is a package of its own (libheif-plugin-libde265), which a machine may lack; the checks install it.
  const opensHeic = () => {
    try {
      return /libde265|ffmpeg/i.test(execFileSync("heif-convert", ["--list-decoders"], { encoding: "utf8" }));
    } catch {
      return false;
    }
  };
  test.skipIf(!process.env.CI && !opensHeic())("is made from a real HEIC photo", async () => {
    const { asset, original } = await photo(mediaFiles.heic());
    await addDisplayCopy(asset.id, original);
    const [copy] = await displays(asset);
    expect(sizeOf(await storage().withLocalFile(copy!.key, (file) => readFile(file)))).toEqual([64, 48]);
  });

  test("is not made for a picture browsers show already", async () => {
    const { asset, original } = await photo(mediaFiles.page(), "image/png");
    await standIn(`touch ${dir}/called`);
    await addDisplayCopy(asset.id, original);
    expect(await displays(asset)).toEqual([]);
    await expect(readFile(path.join(dir, "called"))).rejects.toThrow();
  });

  test("a damaged picture, a missing file or a missing tool leaves only the original, and no name in the logs", async () => {
    const garbage = path.join(dir, "Dinner with Dana.heic");
    await writeFile(garbage, Buffer.alloc(5000, 7));
    const { asset, original } = await photo(garbage);
    await addDisplayCopy(asset.id, original);
    await addDisplayCopy(asset.id, { ...original, key: "gone" });
    process.env.PATH = dir;
    await addDisplayCopy(asset.id, original);
    expect((await filesOf(asset)).map((file) => file.role)).toEqual(["original"]);
    expect(errors).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/Dana|\//);
  });

  test("a tool that hangs is stopped at the time limit, and one that is called off at once", async () => {
    const { asset, original } = await photo(mediaFiles.heif(), "image/heif");
    await standIn("exec sleep 20");
    mediaLimits.displayMs = 200;
    let started = Date.now();
    await addDisplayCopy(asset.id, original);
    expect(Date.now() - started).toBeLessThan(5000);

    mediaLimits.displayMs = saved.limits.displayMs;
    started = Date.now();
    await addDisplayCopy(asset.id, original, AbortSignal.timeout(100));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await displays(asset)).toEqual([]);
  });

  test("one picture is opened at a time, with a ceiling on memory where the system has one", async () => {
    const photos = [await photo(mediaFiles.heif(), "image/heif"), await photo(mediaFiles.heif(), "image/heif"), await photo(mediaFiles.heif(), "image/heif")];
    await standIn(`echo in >> ${dir}/log; ulimit -v > ${dir}/ceiling; sleep 0.1; echo out >> ${dir}/log; exit 1`);
    await Promise.all(photos.map(({ asset, original }) => addDisplayCopy(asset.id, original)));
    expect((await readFile(path.join(dir, "log"), "utf8")).trim().split("\n")).toEqual(["in", "out", "in", "out", "in", "out"]);
    if (process.platform === "linux") expect((await readFile(path.join(dir, "ceiling"), "utf8")).trim()).toBe(String(512 * 1024));
  });
});

describe("where it is shown", () => {
  let api: Client;
  beforeEach(async () => {
    api = await client();
    await api.signIn(await createOwner());
  });

  /** An original, and a copy that can be told apart from it, without a conversion. */
  async function shown() {
    const made = await photo(mediaFiles.heic());
    await db()
      .insertInto("files")
      .values({ asset_id: made.asset.id, role: "display", key: "display-key", filename: "photo.jpg", content_type: "image/jpeg", byte_size: 3 })
      .execute();
    const jpeg = path.join(dir, "display.jpg");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=80x60", "-frames:v", "1", jpeg]);
    await storage().put("display-key", jpeg, "image/jpeg");
    return { ...made, jpeg: await readFile(jpeg), heic: await readFile(mediaFiles.heic()) };
  }

  test("the picture is the JPEG to look at and the original to download", async () => {
    const { asset, jpeg, heic } = await shown();
    const follow = async (url: string) => api.get(url.replace(/^https?:\/\/[^/]+/, ""));

    const look = await follow(String((await api.get(`/api/inputs/${asset.id}/media`)).headers.location));
    expect(look.headers["content-type"]).toBe("image/jpeg");
    expect(look.raw.equals(jpeg)).toBe(true);
    expect((await follow((await api.get(`/api/inputs/${asset.id}/media/link`)).json.url)).raw.equals(jpeg)).toBe(true);

    for (const url of [(await api.get(`/api/inputs/${asset.id}/media?download=1`)).headers.location, (await api.get(`/api/inputs/${asset.id}/media/link?download=1`)).json.url]) {
      const original = await follow(String(url));
      expect(original.headers["content-type"]).toBe("image/heic");
      expect(String(original.headers["content-disposition"])).toMatch(/^attachment.*photo\.heic/);
      expect(original.raw.equals(heic)).toBe(true);
    }
  });

  test("the entry still describes the original", async () => {
    const { entry } = await shown();
    expect((await api.entry(entry.id)).inputs[0]).toMatchObject({ filename: "photo.heic", content_type: "image/heic" });
  });

  test("the book prints the JPEG, once", async () => {
    await shown();
    const html = (await api.get("/api/book?from=2019-01-01&to=2019-12-31")).raw.toString("utf8");
    const pictures = [...html.matchAll(/src="data:image\/jpeg;base64,([^"]+)"/g)];
    expect(pictures.map((one) => sizeOf(Buffer.from(one[1]!, "base64")))).toEqual([[80, 60]]);
    expect(html).not.toContain("could not be shown");
  });

  test("the export holds the original and not the JPEG, and the imports with their records", async () => {
    const { entry, heic } = await shown();
    await imported(entry, { text: "as Day One wrote it" });
    const zip = path.join(dir, "export.zip");
    await writeFile(zip, (await api.get("/api/export")).raw);
    const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
    const pictures = names.filter((name) => /\.(heic|jpg)$/.test(name));
    expect(pictures).toEqual([`entries/2019-06-02-entry-${entry.id}/01-image.heic`]);
    expect(execFileSync("unzip", ["-p", zip, pictures[0]!]).equals(heic)).toBe(true);
    const journal = JSON.parse(execFileSync("unzip", ["-p", zip, "journal.json"], { encoding: "utf8" }));
    expect(journal.imports).toMatchObject([{ id: 1, source: "day_one", filename: "old.zip" }]);
    expect(journal.import_items).toMatchObject([{ import_id: 1, uid: "dayone:1", entry_id: entry.id, source: { text: "as Day One wrote it" } }]);
  });
});

async function imported(entry: EntryRow, source: unknown): Promise<number> {
  const { id } = await db().insertInto("imports").values({ filename: "old.zip", source: "day_one", status: "saved" }).returning("id").executeTakeFirstOrThrow();
  await db()
    .insertInto("import_items")
    .values({ import_id: id, position: 0, uid: "dayone:1", status: "saved", entry_id: entry.id, source: source === null ? null : JSON.stringify(source) })
    .execute();
  return id;
}

describe("where an entry came from", () => {
  test("is told on a single entry only", async () => {
    const entry = await textEntry("By the sea");
    const id = await imported(entry, { uuid: "x", _import: { place: "Lisbon", tags: ["travel"], starred: true, left_out: ["map.pdf"] } });
    const other = await textEntry("Written here");
    expect((await entryDetail(entry)).imported_from).toEqual({ import_id: id, source: "day_one", place: "Lisbon", tags: ["travel"], starred: true, left_out: ["map.pdf"] });
    expect((await entryDetail(other)).imported_from).toBeNull();
    for (const summary of await entrySummaries([entry, other])) {
      expect(summary).not.toHaveProperty("imported_from");
      expect(summary.ai).toBe("full");
    }
  });

  test("without the note, or with an odd one, says only which export", async () => {
    const bare = { source: "day_one", place: null, tags: [], starred: false, left_out: [] };
    for (const source of [null, { uuid: "x" }, { _import: "odd" }, { _import: { place: 4, tags: "a", starred: "yes", left_out: [1] } }]) {
      const entry = await textEntry("Words");
      const id = await imported(entry, source);
      expect((await entryDetail(entry)).imported_from).toEqual({ import_id: id, ...bare });
    }
  });
});
