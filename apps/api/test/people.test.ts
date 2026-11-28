import { beforeEach, describe, expect, test } from "vitest";
import { db } from "../src/db";
import { Client, client, createOwner } from "./support/helpers";
import { entity, link, mention, passage, reloadEntity, resetPhase2, rows } from "./support/phase2";

describe("people, places, projects and interests", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("the list shows who and what the journal mentions, most recently mentioned first", async () => {
    const dana = await entity("person", "Dana Levi", { aliases: ["my sister", "Dani"], relation: "sister" });
    const aviv = await entity("person", "Aviv");
    const sailing = await entity("interest", "Sailing");
    const unmentioned = await entity("person", "Nobody Yet");

    const early = await passage("Went sailing with my sister.", "2026-11-05");
    const late = await passage("Coffee with Aviv. Dani joined later.", "2026-11-20");
    await mention(dana, early, "my sister");
    await mention(sailing, early, "sailing");
    await mention(aviv, late);
    await mention(dana, late, "Dani");

    const listed = await api.get("/api/entities");
    expect(listed.status).toBe(200);
    // Both seen last on the 20th; more mentions first.
    expect(listed.json.entities.map((row: any) => row.name)).toEqual(["Dana Levi", "Aviv", "Sailing"]);
    expect(listed.json.entities[0]).toEqual({
      id: dana.id,
      kind: "person",
      name: "Dana Levi",
      aliases: ["my sister", "Dani"],
      relation: "sister",
      summary: null,
      first_seen_on: "2026-11-05",
      last_seen_on: "2026-11-20",
      mention_count: 2,
      entry_count: 2,
      archived: false,
    });
    expect(listed.json.entities.some((row: any) => row.id === unmentioned.id)).toBe(false);

    expect((await api.get("/api/entities?kind=interest")).json.entities.map((row: any) => row.name)).toEqual(["Sailing"]);
    // The search reads names, aliases and who they are to you.
    expect((await api.get("/api/entities?q=dani")).json.entities.map((row: any) => row.name)).toEqual(["Dana Levi"]);
    expect((await api.get("/api/entities?q=SISTER")).json.entities.map((row: any) => row.name)).toEqual(["Dana Levi"]);
    expect((await api.get("/api/entities?q=avi")).json.entities.map((row: any) => row.name)).toEqual(["Aviv"]);
    expect((await api.get("/api/entities?q=100%25")).json.entities).toEqual([]);
    expect((await api.get("/api/entities?q=%27);DROP TABLE entities;--")).status).toBe(200);
    const badKind = await api.get("/api/entities?kind=animal");
    expect([badKind.status, badKind.json.message]).toEqual([422, "Choose person, place, project or interest."]);
  });

  test("only live mentions count: archived entries and superseded readings fall away", async () => {
    const dana = await entity("person", "Dana");
    const kept = await passage("Dana called.", "2026-11-10");
    const archived = await passage("Dana visited.", "2026-11-12");
    const reread = await passage("Dana wrote.", "2026-11-14");
    await mention(dana, kept);
    await mention(dana, archived);
    const stale = await mention(dana, reread);
    await db().updateTable("mentions").set({ active: false, superseded_at: new Date() }).where("id", "=", stale.id).execute();
    await api.post(`/api/entries/${archived.entry.id}/archive`);

    const shown = (await api.get("/api/entities")).json.entities[0];
    expect(shown).toMatchObject({ mention_count: 1, entry_count: 1, first_seen_on: "2026-11-10", last_seen_on: "2026-11-10" });
    const sheet = (await api.get(`/api/entities/${dana.id}`)).json;
    expect(sheet.mentions.map((row: any) => row.entry_id)).toEqual([kept.entry.id]);
    expect(sheet.months).toEqual([{ month: "2026-11", mentions: 1 }]);

    // A moment that no longer stands takes its mentions with it, even if they were never marked.
    await db().updateTable("moments").set({ active: false }).where("id", "=", kept.moment.id).execute();
    expect((await api.get("/api/entities")).json.entities).toEqual([]);
    expect((await api.get(`/api/entities/${dana.id}`)).json.entity).toMatchObject({ mention_count: 0, first_seen_on: null });
  });

  test("the sheet: who they are, what was said, who they come up with, and when", async () => {
    const dana = await entity("person", "Dana Levi", { relation: "sister" });
    const aviv = await entity("person", "Aviv");
    const sailing = await entity("interest", "Sailing");
    const gone = await entity("place", "The old flat");

    const october = await passage("Dana Levi is thinking about moving.", "2026-10-28");
    const first = await passage("Went sailing with Dana Levi and Aviv.", "2026-11-05");
    const second = await passage("Dana Levi called about sailing again.", "2026-11-21");
    await mention(dana, october);
    await mention(dana, first);
    await mention(aviv, first);
    await mention(sailing, first, "sailing");
    await mention(dana, second);
    await mention(sailing, second, "sailing");
    await link(dana, sailing, { strength: 0.8, together: 2 });
    await link(dana, aviv, { strength: 0.4, together: 1 });
    await link(dana, gone, { strength: 0.9, together: 3 });
    await db().updateTable("entities").set({ archived_at: new Date() }).where("id", "=", gone.id).execute();

    const sheet = await api.get(`/api/entities/${dana.id}`);
    expect(sheet.status).toBe(200);
    expect(sheet.json.entity).toMatchObject({ name: "Dana Levi", relation: "sister", mention_count: 3, entry_count: 3 });
    expect(sheet.json.mentions.map((row: any) => row.occurred_on)).toEqual(["2026-11-21", "2026-11-05", "2026-10-28"]);
    expect(sheet.json.mentions[1]).toEqual({
      id: expect.any(Number),
      entity: { id: dana.id, kind: "person", name: "Dana Levi" },
      surface: "Dana Levi",
      quote: "Went sailing with Dana Levi and Aviv.",
      moment_id: first.moment.id,
      entry_id: first.entry.id,
      input_id: first.moment.asset_id,
      occurred_on: "2026-11-05",
      start_char: 18,
      end_char: 27,
    });
    expect(sheet.json.next_cursor).toBeNull();
    // Strongest first; an archived entity is not offered as related.
    expect(sheet.json.related).toEqual([
      { entity: { id: sailing.id, kind: "interest", name: "Sailing" }, strength: expect.closeTo(0.8, 5), together_count: 2 },
      { entity: { id: aviv.id, kind: "person", name: "Aviv" }, strength: expect.closeTo(0.4, 5), together_count: 1 },
    ]);
    expect(sheet.json.months).toEqual([
      { month: "2026-10", mentions: 1 },
      { month: "2026-11", mentions: 2 },
    ]);

    expect((await api.get("/api/entities/9999")).status).toBe(404);
    expect((await api.get("/api/entities/not-a-number")).status).toBe(404);
  });

  test("a long sheet pages through its mentions", async () => {
    const dana = await entity("person", "Dana");
    for (let day = 1; day <= 9; day += 1) {
      for (let index = 0; index < 4; index += 1) await mention(dana, await passage(`Dana, day ${day}, entry ${index}.`, `2026-10-0${day}`));
    }

    const sheet = (await api.get(`/api/entities/${dana.id}`)).json;
    expect(sheet.mentions).toHaveLength(30);
    expect(sheet.next_cursor).toMatch(/^2026-10-\d\d_\d+$/);
    const rest = await api.get(`/api/entities/${dana.id}/mentions?cursor=${sheet.next_cursor}`);
    expect(rest.json.mentions).toHaveLength(6);
    expect(rest.json.next_cursor).toBeNull();
    const all = [...sheet.mentions, ...rest.json.mentions].map((row: any) => row.id);
    expect(new Set(all).size).toBe(36);
    expect((await api.get(`/api/entities/${dana.id}/mentions?cursor=nonsense`)).status).toBe(422);
  });

  test("your own name, aliases and relation outrank the machine's from then on", async () => {
    const row = await entity("person", "Avi", { aliases: ["A."] });
    await mention(row, await passage("Avi came by."));

    const renamed = await api.patch(`/api/entities/${row.id}`, { name: "Aviv Cohen", relation: " old friend " });
    expect(renamed.status).toBe(200);
    // The name it used to have is kept as an alias, so the same words are still recognised.
    expect(renamed.json.entity).toMatchObject({ name: "Aviv Cohen", aliases: ["A.", "Avi"], relation: "old friend", mention_count: 1 });
    expect((await reloadEntity(row.id)).user_edited_at).toBeInstanceOf(Date);

    const aliased = await api.patch(`/api/entities/${row.id}`, { aliases: ["Avi", "avi", " Vivi ", "Aviv Cohen"], kind: "person" });
    expect(aliased.json.entity.aliases).toEqual(["Avi", "Vivi"]);
    expect((await api.patch(`/api/entities/${row.id}`, { relation: null })).json.entity.relation).toBeNull();

    const archived = await api.patch(`/api/entities/${row.id}`, { archived: true });
    expect(archived.json.entity.archived).toBe(true);
    expect((await api.get("/api/entities")).json.entities).toEqual([]);
    expect((await api.get("/api/entities?archived=1")).json.entities.map((entry: any) => entry.name)).toEqual(["Aviv Cohen"]);
    expect((await api.patch(`/api/entities/${row.id}`, { archived: false })).json.entity.archived).toBe(false);
    expect(await rows("entities")).toBe(1);

    const blank = await api.patch(`/api/entities/${row.id}`, { name: "" });
    expect([blank.status, blank.json.message]).toEqual([422, "Give it a name."]);
    const wrongKind = await api.patch(`/api/entities/${row.id}`, { kind: "animal" });
    expect([wrongKind.status, wrongKind.json.message]).toEqual([422, "Choose person, place, project or interest."]);
    expect((await api.patch("/api/entities/9999", { name: "X" })).status).toBe(404);
  });

  test("merging moves every mention and alias, repoints links and counts them again, and deletes nothing", async () => {
    const sister = await entity("person", "My sister", { aliases: ["sis"], relation: "sister" });
    const dana = await entity("person", "Dana Levi", { aliases: ["Dani"] });
    const aviv = await entity("person", "Aviv");
    const sailing = await entity("interest", "Sailing");

    const one = await passage("Went sailing with my sister and Aviv.", "2026-11-05");
    const two = await passage("Dana Levi and Aviv argued about sailing.", "2026-11-12");
    const three = await passage("My sister, Dana Levi, called.", "2026-11-19");
    await mention(sister, one, "my sister");
    await mention(aviv, one);
    await mention(sailing, one, "sailing");
    await mention(dana, two);
    await mention(aviv, two);
    await mention(sailing, two, "sailing");
    await mention(sister, three, "My sister");
    await mention(dana, three);

    await link(sister, aviv, { strength: 0.3, together: 1, lastSeen: "2026-11-05" });
    await link(sister, sailing, { strength: 0.3, together: 1, lastSeen: "2026-11-05" });
    await link(dana, aviv, { strength: 0.6, together: 1, lastSeen: "2026-11-12" });
    await link(sister, dana, { strength: 0.5, together: 1, lastSeen: "2026-11-19" });

    const merged = await api.post(`/api/entities/${sister.id}/merge`, { into_id: dana.id });
    expect(merged.status).toBe(200);
    expect(merged.json.entity).toMatchObject({
      id: dana.id,
      name: "Dana Levi",
      aliases: ["Dani", "My sister", "sis"],
      relation: "sister", // the survivor had none, so it takes the other's
      mention_count: 4,
      entry_count: 3,
      first_seen_on: "2026-11-05",
      last_seen_on: "2026-11-19",
    });

    // Nothing is deleted: the merged entity stays, pointing at the survivor, with no mentions left.
    expect(await rows("entities")).toBe(4);
    expect(await rows("mentions")).toBe(8);
    const left = await reloadEntity(sister.id);
    expect([left.merged_into_id, left.mention_count]).toEqual([dana.id, 0]);
    expect((await reloadEntity(dana.id)).mention_count).toBe(4);
    expect((await api.get("/api/entities")).json.entities.map((row: any) => row.name).sort()).toEqual(["Aviv", "Dana Levi", "Sailing"]);

    // Links: the two with Aviv became one, the one with sailing moved over, the one joining the pair is gone.
    const links = await db().selectFrom("links").selectAll().orderBy("a_id").orderBy("b_id").execute();
    expect(links.map((row) => [row.a_id, row.b_id, row.together_count, Number(row.strength).toFixed(1), row.last_seen_on])).toEqual([
      // Strength and last seen are worked out again from the mentions as they now stand (the connect
      // pass's formula): two moments mention both, three mention either, so 2/3.
      [dana.id, aviv.id, 2, "0.7", "2026-11-12"],
      [dana.id, sailing.id, 2, "0.7", "2026-11-12"],
    ]);

    // Asking for the merged one answers with the one it became.
    const sheet = (await api.get(`/api/entities/${sister.id}`)).json;
    expect(sheet.entity.id).toBe(dana.id);
    expect(sheet.mentions).toHaveLength(4);
    expect(sheet.related.map((row: any) => [row.entity.name, row.together_count])).toEqual([
      ["Aviv", 2],
      ["Sailing", 2],
    ]);
    expect((await api.get(`/api/entities/${sister.id}/mentions`)).json.mentions).toHaveLength(4);

    // Doing it again changes nothing.
    const again = await api.post(`/api/entities/${sister.id}/merge`, { into_id: dana.id });
    expect([again.status, again.json.entity.mention_count]).toEqual([200, 4]);
    expect(await rows("links")).toBe(2);
  });

  test("a merge that makes no sense is refused", async () => {
    const one = await entity("person", "One");
    const two = await entity("person", "Two");
    const three = await entity("person", "Three");
    await api.post(`/api/entities/${one.id}/merge`, { into_id: two.id });

    const self = await api.post(`/api/entities/${two.id}/merge`, { into_id: two.id });
    expect([self.status, self.json.message]).toEqual([422, "An entity cannot be merged into itself."]);
    const intoMerged = await api.post(`/api/entities/${three.id}/merge`, { into_id: one.id });
    expect([intoMerged.status, intoMerged.json.message]).toEqual([422, "That one has itself been merged. Merge into the one it became."]);
    const alreadyElsewhere = await api.post(`/api/entities/${one.id}/merge`, { into_id: three.id });
    expect([alreadyElsewhere.status, alreadyElsewhere.json.message]).toEqual([422, "This one has already been merged into another."]);
    const missing = await api.post(`/api/entities/${three.id}/merge`, { into_id: 9999 });
    expect([missing.status, missing.json.message]).toEqual([422, "The one to merge into does not exist."]);
    const noTarget = await api.post(`/api/entities/${three.id}/merge`, {});
    expect([noTarget.status, noTarget.json.message]).toEqual([422, "Say which one to merge this into."]);
    expect((await api.post("/api/entities/9999/merge", { into_id: two.id })).status).toBe(404);
    const edit = await api.patch(`/api/entities/${one.id}`, { name: "Uno" });
    expect([edit.status, edit.json.message]).toEqual([422, "This one was merged into another. Edit that one instead."]);

    // A chain collapses: what was merged into Two follows it into Three.
    await api.post(`/api/entities/${two.id}/merge`, { into_id: three.id });
    expect((await reloadEntity(one.id)).merged_into_id).toBe(three.id);
    expect((await api.get(`/api/entities/${one.id}`)).json.entity).toMatchObject({ id: three.id, aliases: ["Two", "One"] });
  });
});
