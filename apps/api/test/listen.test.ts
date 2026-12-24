import { beforeEach, describe, expect, test } from "vitest";
import { db, json } from "../src/db";
import type { AssetRow, EntryRow } from "../src/db/schema";
import { addAsset, attachFile, Client, client, createOwner, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";

let api: Client;

beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
});

async function recording(entry: EntryRow, position = 0, duration_ms: number | null = 2000): Promise<AssetRow> {
  const asset = await addAsset(entry, { kind: "audio", position });
  await db().updateTable("assets").set({ duration_ms }).where("id", "=", asset.id).execute();
  await attachFile(asset, mediaFiles.page(), "audio/mp4"); // only that a file landed matters here
  return asset;
}

async function voice(day: string, duration_ms: number | null = 2000, preview: string | null = null): Promise<{ entry: EntryRow; asset: AssetRow }> {
  const entry = await db().insertInto("entries").values({ kind: "voice", origin: "live", occurred_on: day, preview }).returningAll().executeTakeFirstOrThrow();
  return { entry, asset: await recording(entry, 0, duration_ms) };
}

/** Its words, each given stretch timed to start where it says. */
async function words(asset: AssetRow, text: string, times: [string, number][] = [], version = 1): Promise<number> {
  const segments = times.map(([part, start_ms]) => ({ start_char: text.indexOf(part), end_char: text.indexOf(part) + part.length, start_ms, end_ms: start_ms + 500 }));
  await db().updateTable("transcripts").set({ current: false }).where("asset_id", "=", asset.id).execute();
  const row = await db()
    .insertInto("transcripts")
    .values({ entry_id: asset.entry_id, asset_id: asset.id, version, source: "machine", text, segments: json(segments) })
    .returningAll()
    .executeTakeFirstOrThrow();
  return row.id;
}

async function moments(asset: AssetRow, transcript_id: number, text: string, parts: { text: string; label?: string }[]): Promise<void> {
  for (const [position, part] of parts.entries()) {
    const start_char = text.indexOf(part.text);
    await db()
      .insertInto("moments")
      .values({ entry_id: asset.entry_id, asset_id: asset.id, transcript_id, position, start_char, end_char: start_char + part.text.length, text: part.text, label: part.label ?? null })
      .execute();
  }
}

const listen = async (query = "") => (await api.get(`/api/listen${query}`)).json;
const ids = (page: any): number[] => page.items.map((item: any) => item.input_id);

describe("listening back", () => {
  test("nothing recorded, nothing to hear", async () => {
    await textEntry("Only words");
    expect(await listen()).toEqual({ items: [], next_cursor: null, count: 0, total_ms: 0 });
  });

  test("recordings oldest day first, an entry's own in their order, with how many and how long", async () => {
    const late = await voice("2026-03-02", 5000, "Walking home");
    const early = await voice("2025-03-02", null);
    const second = await recording(early.entry, 1, 1500);
    const sameDay = await voice("2026-03-02", 700);

    const page = await listen();
    expect(ids(page)).toEqual([early.asset.id, second.id, late.asset.id, sameDay.asset.id]);
    expect(page).toMatchObject({ count: 4, total_ms: 7200, next_cursor: null });
    expect(page.items[2]).toEqual({ input_id: late.asset.id, duration_ms: 5000, entry: { id: late.entry.id, kind: "voice", occurred_on: "2026-03-02" }, title: "Walking home", passages: [] });
  });

  test("a recording added to a typed entry is heard; archived entries, films and files that never landed are not", async () => {
    const typed = await textEntry("Some words", "2026-01-02");
    const added = await recording(typed, 1);
    await addAsset(typed, { kind: "audio", position: 2 });
    await attachFile(await addAsset(typed, { kind: "video", position: 3 }), mediaFiles.page(), "video/mp4");
    const gone = await voice("2026-01-03");
    await db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", gone.entry.id).execute();
    const page = await listen();
    expect(ids(page)).toEqual([added.id]);
    expect(page).toMatchObject({ count: 1, total_ms: 2000 });
  });

  test("only the days asked for, the first and last included", async () => {
    const [, first, last] = [await voice("2026-02-28"), await voice("2026-03-01"), await voice("2026-03-31"), await voice("2026-04-01")];
    const page = await listen("?from=2026-03-01&to=2026-03-31");
    expect(ids(page)).toEqual([first!.asset.id, last!.asset.id]);
    expect(page.count).toBe(2);
    expect((await listen("?from=2026-03-31")).count).toBe(2);
    expect((await listen("?to=2026-03-01")).count).toBe(2);
  });

  test("the words as they read now, by moment and paragraph, each with its time", async () => {
    const { asset } = await voice("2026-03-02", 9000, "The river");
    const text = "The river was high. Then I thought of Mira.\n\nShe would have laughed.\n\nNo time here.";
    const transcript = await words(asset, text, [["The river was high.", 400], ["Then I thought of Mira.", 2500], ["She would have laughed.", 6000]]);
    await moments(asset, transcript, text, [{ text: "The river was high." }, { text: "Then I thought of Mira.\n\nShe would have laughed.\n\nNo time here.", label: "Mira" }]);

    const [item] = (await listen()).items;
    expect(item.title).toBe("Mira");
    expect(item.passages).toEqual([
      { start_ms: 400, text: "The river was high." },
      { start_ms: 2500, text: "Then I thought of Mira." },
      { start_ms: 6000, text: "She would have laughed." },
      { start_ms: null, text: "No time here." },
    ]);
  });

  test("corrected words show at once, before they are split into moments again", async () => {
    const { asset } = await voice("2026-03-02");
    const old = await words(asset, "As first herd", [["As first herd", 0]]);
    await moments(asset, old, "As first herd", [{ text: "As first herd", label: "Before" }]);
    await words(asset, "As first heard\r\n\r\nand put right", [["As first heard", 100]], 2);
    const [item] = (await listen()).items;
    expect(item.passages).toEqual([{ start_ms: 100, text: "As first heard" }, { start_ms: null, text: "and put right" }]);
    expect(item.title).toBe("Before");
  });

  test("thirty at a time, each once, with the same count on every page", async () => {
    const all: number[] = [];
    for (let day = 1; day <= 16; day += 1) {
      const { entry, asset } = await voice(`2026-02-${String(day).padStart(2, "0")}`, 1000);
      all.push(asset.id, (await recording(entry, 1, 1000)).id, (await recording(entry, 1, 1000)).id);
    }
    const first = await listen("?from=2026-02-01");
    expect(first.items).toHaveLength(30);
    const second = await listen(`?from=2026-02-01&cursor=${first.next_cursor}`);
    expect([...ids(first), ...ids(second)]).toEqual(all);
    expect(second).toMatchObject({ next_cursor: null, count: 48, total_ms: 48_000 });
  });

  test("days and cursors that are not ones are refused", async () => {
    for (const query of ["from=soon", "from=", "to=2026-02-30", "from=2026-01-02&to=2026-01-01", "from=2026-01-01&from=2026-01-02", "cursor=nonsense", "cursor=2026-02-30_1_0_1", "cursor=2026-02-03_1", "cursor=2026-02-03_1_0_x"]) {
      expect([query, (await api.get(`/api/listen?${query}`)).status]).toEqual([query, 422]);
    }
  });

  test("signed out, it cannot be read", async () => {
    expect((await (await client()).get("/api/listen")).status).toBe(401);
  });
});
