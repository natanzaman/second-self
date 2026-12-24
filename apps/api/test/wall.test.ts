import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../src/db";
import type { AssetRow, EntryRow } from "../src/db/schema";
import { BOOK_MAX_ENTRIES } from "../src/domain/book";
import { storage } from "../src/storage";
import { addAsset, attachFile, Client, client, createOwner, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { passage } from "./support/phase2";

let api: Client;

beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function photoEntry(day: string, pages = 1): Promise<{ entry: EntryRow; assets: AssetRow[] }> {
  const entry = await db().insertInto("entries").values({ kind: "photo", origin: "live", occurred_on: day }).returningAll().executeTakeFirstOrThrow();
  const assets: AssetRow[] = [];
  for (let position = 0; position < pages; position += 1) assets.push(await picture(entry, position));
  return { entry, assets };
}

async function picture(entry: EntryRow, position = 0): Promise<AssetRow> {
  const asset = await addAsset(entry, { kind: "image", position });
  await attachFile(asset, mediaFiles.page(), "image/png");
  return asset;
}

async function filmEntry(day: string, duration_ms: number | null = 2000): Promise<{ entry: EntryRow; asset: AssetRow }> {
  const entry = await db().insertInto("entries").values({ kind: "video", origin: "live", occurred_on: day }).returningAll().executeTakeFirstOrThrow();
  const asset = await addAsset(entry, { kind: "video" });
  await db().updateTable("assets").set({ duration_ms }).where("id", "=", asset.id).execute();
  await attachFile(asset, mediaFiles.video(1), "video/mp4");
  return { entry, asset };
}

const archive = (entry: Pick<EntryRow, "id">) => db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", entry.id).execute();
const read = (asset: AssetRow, text: string) =>
  db().insertInto("transcripts").values({ entry_id: asset.entry_id, asset_id: asset.id, version: 1, source: "machine", text }).execute();

describe("the wall", () => {
  const wall = async (query = "") => (await api.get(`/api/wall${query}`)).json;
  const ids = (page: any): number[] => page.items.map((item: any) => item.input_id);

  test("an empty journal has an empty wall", async () => {
    await textEntry("Only words");
    expect(await wall()).toEqual({ items: [], next_cursor: null });
  });

  test("pages and films, the newest day first and an entry's pages in their own order", async () => {
    const old = await photoEntry("2025-03-02", 3);
    const film = await filmEntry("2026-03-02");
    const first = await photoEntry("2026-01-01");
    const second = await photoEntry("2026-01-01");
    await db().updateTable("entries").set({ preview: "Milk, bread" }).where("id", "=", film.entry.id).execute();

    const page = await wall();
    expect(ids(page)).toEqual([film.asset.id, second.assets[0]!.id, first.assets[0]!.id, ...old.assets.map((asset) => asset.id)]);
    expect(page.items[0]).toEqual({ input_id: film.asset.id, kind: "video", duration_ms: 2000, entry: { id: film.entry.id, kind: "video", occurred_on: "2026-03-02", preview: "Milk, bread" } });
    expect(page.next_cursor).toBeNull();

    expect(ids(await wall("?kind=video"))).toEqual([film.asset.id]);
    expect(ids(await wall("?kind=image"))).toHaveLength(5);
  });

  test("a page added to a typed entry is on it; archived entries and inputs with no file are not", async () => {
    const typed = await textEntry("Some words", "2026-01-02");
    const added = await picture(typed, 1);
    await addAsset(typed, { kind: "image", position: 2 });
    await archive((await photoEntry("2026-01-03")).entry);
    const page = await wall();
    expect(ids(page)).toEqual([added.id]);
    expect(page.items[0].entry.kind).toBe("text");
  });

  test("a picture that came with an imported entry is a photo; a page added to it later is not", async () => {
    const { entry, assets } = await photoEntry("2019-06-02");
    await db().updateTable("entries").set({ ai_mode: "off" }).where("id", "=", entry.id).execute();
    const added = await picture(entry, 1);
    await db().updateTable("assets").set({ role: "addition" }).where("id", "=", added.id).execute();
    const film = await filmEntry("2019-06-01");
    await db().updateTable("entries").set({ ai_mode: "quiet" }).where("id", "=", film.entry.id).execute();
    const taken = await photoEntry("2019-05-01");
    expect((await wall()).items.map((item: any) => [item.input_id, item.photo])).toEqual([[assets[0]!.id, true], [added.id, undefined], [film.asset.id, undefined], [taken.assets[0]!.id, undefined]]);
  });

  test("forty at a time, each once, even when an entry's pages fall across two", async () => {
    const all: number[] = [];
    for (const [day, pages] of [["2026-02-03", 38], ["2026-02-02", 5], ["2026-02-01", 39]] as const) all.push(...(await photoEntry(day, pages)).assets.map((asset) => asset.id));
    const first = await wall();
    expect(first.items).toHaveLength(40);
    const second = await wall(`?cursor=${first.next_cursor}`);
    expect(second.items).toHaveLength(40);
    const third = await wall(`?kind=image&cursor=${second.next_cursor}`);
    expect(third.next_cursor).toBeNull();
    expect([...ids(first), ...ids(second), ...ids(third)]).toEqual(all);
  });

  test("a kind or a cursor that is not one is refused", async () => {
    for (const query of ["kind=audio", "kind=", "cursor=nonsense", "cursor=2026-02-30_1_0_1", "cursor=2026-02-03_1", "cursor=2026-02-03_1_0_x", "kind=image&kind=video"]) {
      expect([query, (await api.get(`/api/wall?${query}`)).status]).toEqual([query, 422]);
    }
  });
});

describe("the book", () => {
  const book = (from = "2026-01-01", to = "2026-12-31") => api.get(`/api/book?from=${from}&to=${to}`);
  const html = async (from?: string, to?: string) => (await book(from, to)).raw.toString("utf8");

  test("a cover, then each month and entry in order, on a page that can load and run nothing", async () => {
    await passage("The second of March, later written", "2026-03-02");
    await passage("New year", "2026-01-01");
    await passage("Again on the second", "2026-03-02");
    await passage("The year before", "2025-12-31");
    await passage("The year after", "2027-01-01");
    await archive((await passage("Put away", "2026-02-01")).entry);

    const response = await book();
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    const policy = String(response.headers["content-security-policy"]);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("img-src data:");
    expect(policy).toMatch(/style-src 'sha256-[^']+'/);
    expect(policy).not.toMatch(/script-src|unsafe-inline|https?:/);

    const text = response.raw.toString("utf8");
    expect(text).toMatch(/^<!doctype html>/i);
    expect(text.trimEnd()).toMatch(/<\/html>$/);
    expect(text).toMatch(/<h1>2026<\/h1>/);
    expect(text).toContain("3 entries");
    expect(text).not.toMatch(/<script|<link|\ssrc="(?!data:)|\sstyle=/i);
    const places = ["January 2026", "Thursday 1 January 2026", "New year", "March 2026", "Monday 2 March 2026", "The second of March, later written", "Again on the second"].map((part) => text.indexOf(part));
    expect(places.every((place) => place > 0)).toBe(true);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
    for (const absent of ["The year before", "The year after", "Put away", "February"]) expect(text).not.toContain(absent);
    expect(text.match(/<section class="month">/g)).toHaveLength(2);
  });

  test("prints on pages of its own size, a new one for each month", async () => {
    const text = await html();
    expect(text).toMatch(/@page\s*\{[^}]*size:/);
    expect(text).toMatch(/\.month\s*\{[^}]*break-before:\s*page/);
    expect(text).toContain("Nothing was written in these days.");
  });

  test("the policy names the very styles in the page", async () => {
    const response = await book();
    const css = response.raw.toString("utf8").match(/<style>([\s\S]*?)<\/style>/)![1]!;
    const { createHash } = await import("node:crypto");
    expect(response.headers["content-security-policy"]).toContain(`'sha256-${createHash("sha256").update(css).digest("base64")}'`);
  });

  test("everything written is escaped, and each paragraph finds its own direction", async () => {
    await passage(`<script>alert("1")</script> & <img src=x onerror='go()'>\r\n\r\nשלום עולם\nשורה שנייה\n\n\n`, "2026-03-02");
    const text = await html();
    expect(text).not.toMatch(/<script|<img/);
    expect(text).toContain(`<p dir="auto">&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt; &amp; &lt;img src=x onerror=&#39;go()&#39;&gt;</p>`);
    expect(text).toContain(`<p dir="auto">שלום עולם\nשורה שנייה</p>`);
    expect(text).not.toContain(`<p dir="auto"></p>`);
  });

  test("the text as it reads now, or as typed when it has not been read yet", async () => {
    const { moment, entry } = await passage("As first heard", "2026-03-02");
    await db().updateTable("transcripts").set({ current: false }).where("id", "=", moment.transcript_id).execute();
    await db().insertInto("transcripts").values({ entry_id: entry.id, asset_id: moment.asset_id, version: 2, source: "user", text: "As put right" }).execute();
    await textEntry("Typed a moment ago", "2026-03-03");
    await filmEntry("2026-03-04");
    const text = await html();
    expect(text).not.toContain("As first heard");
    expect(text).toContain("As put right");
    expect(text).toContain("Typed a moment ago");
    expect(text).toContain("No words yet.");
  });

  test("photographed pages are inside it, made smaller, each before its own words", async () => {
    const { assets } = await photoEntry("2026-03-02", 2);
    await read(assets[0]!, "Page one says");
    await read(assets[1]!, "Page two says");
    const text = await html();
    const images = [...text.matchAll(/src="data:image\/jpeg;base64,([^"]+)"/g)];
    expect(images).toHaveLength(2);
    const jpeg = Buffer.from(images[0]![1]!, "base64");
    expect(jpeg.subarray(0, 2).toString("hex")).toBe("ffd8");
    // The start-of-frame marker holds the size: the page was 3000 wide.
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    expect([jpeg.readUInt16BE(frame + 7), jpeg.readUInt16BE(frame + 5)]).toEqual([1400, 934]);
    expect(images[0]!.index).toBeLessThan(text.indexOf("Page one says"));
    expect(text.indexOf("Page one says")).toBeLessThan(images[1]!.index);
    expect(images[1]!.index).toBeLessThan(text.indexOf("Page two says"));
  });

  test("a page that cannot be opened leaves a line in its place, and the book goes on", async () => {
    const { assets } = await photoEntry("2026-03-02");
    await read(assets[0]!, "Its words are kept");
    await passage("The day after", "2026-03-03");
    vi.spyOn(storage(), "withLocalFile").mockRejectedValue(new Error("gone"));
    const text = await html();
    expect(text).toContain("A photographed page could not be shown here.");
    expect(text).toContain("Its words are kept");
    expect(text).toContain("The day after");
    expect(text.trimEnd()).toMatch(/<\/html>$/);
  });

  test("the cover names the days when they are not a whole year", async () => {
    await passage("One", "2026-03-02");
    expect(await html("2026-03-01", "2026-06-04")).toContain("<h1>1\u00a0March to 4\u00a0June 2026</h1>");
    expect(await html("2025-12-01", "2026-06-04")).toContain("<h1>1\u00a0December 2025 to 4\u00a0June 2026</h1>");
    const day = await html("2026-03-02", "2026-03-02");
    expect(day).toContain("<h1>2\u00a0March 2026</h1>");
    expect(day).toContain("1 entry");
  });

  test("days that are not dates, missing or out of order are refused", async () => {
    for (const query of ["", "?from=2026-01-01", "?from=2026-02-30&to=2026-03-01", "?from=2026-01-01&to=soon", "?from=2026-01-02&to=2026-01-01"]) {
      const response = await api.get(`/api/book${query}`);
      expect([query, response.status, response.json?.error]).toEqual([query, 422, "invalid"]);
    }
  });

  test("more entries than one book holds asks for fewer days", async () => {
    await db()
      .insertInto("entries")
      .values(Array.from({ length: BOOK_MAX_ENTRIES + 1 }, () => ({ kind: "text", occurred_on: "2026-01-01" })))
      .execute();
    const response = await book();
    expect(response.status).toBe(422);
    expect(response.json.message).toMatch(/shorter/);
    expect((await book("2026-01-02")).status).toBe(200);
    await db().deleteFrom("entries").where("id", "=", 1).execute();
    expect((await book()).status).toBe(200);
  });
});

test("signed out, neither can be read", async () => {
  const stranger = await client();
  for (const url of ["/api/wall", "/api/book?from=2026-01-01&to=2026-12-31"]) {
    expect([url, (await stranger.get(url)).status]).toEqual([url, 401]);
  }
});
