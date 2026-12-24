import { SEARCH_LIMIT } from "@second-self/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { ai } from "../src/ai";
import { db } from "../src/db";
import { mergeEntities } from "../src/domain/entities";
import { FakeEmbedding } from "./support/fake-ai";
import { Client, client, createOwner, process, textEntry } from "./support/helpers";
import { entity, mention, passage, resetPhase2 } from "./support/phase2";

describe("search filters", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  const find = async (query: string) => {
    const response = await api.get(`/api/search?${query}`);
    expect(response.status).toBe(200);
    return response.json as { query: string; entity?: unknown; results: { id: number; text: string; matched: string; highlight: { text: string; hit: boolean }[] }[] };
  };
  const texts = async (query: string) => (await find(query)).results.map((result) => result.text);
  const setKind = (at: { entry: { id: number } }, kind: string) => db().updateTable("entries").set({ kind }).where("id", "=", at.entry.id).execute();

  test("who or what: only the moments that mention it, each once", async () => {
    const dana = await entity("person", "Dana");
    const aviv = await entity("person", "Aviv");
    const both = await passage("Sailing with Dana, and Dana steered.", "2026-11-10");
    await mention(dana, both);
    await mention(dana, both);
    await mention(aviv, await passage("Sailing with Aviv.", "2026-11-11"));
    await passage("Sailing alone.", "2026-11-12");

    const found = await find(`q=sailing&entity=${dana.id}`);
    expect(found.results.map((result) => result.text)).toEqual(["Sailing with Dana, and Dana steered."]);
    expect(found.results[0]!.highlight.some((piece) => piece.hit)).toBe(true);
    expect(found.entity).toEqual({ id: dana.id, kind: "person", name: "Dana" });
    // Without the filter nothing is different.
    expect(await find("q=sailing")).not.toHaveProperty("entity");
    expect(await texts("q=sailing")).toHaveLength(3);
  });

  test("one merged into another finds what the survivor finds, under its name", async () => {
    const dani = await entity("person", "Dani");
    const dana = await entity("person", "Dana");
    await mention(dani, await passage("Dani called.", "2026-11-10"));
    await mention(dana, await passage("Dana called.", "2026-11-11"));
    await mergeEntities(dani.id, dana.id);

    const found = await find(`q=called&entity=${dani.id}`);
    expect(found.results.map((result) => result.text).sort()).toEqual(["Dana called.", "Dani called."]);
    expect(found.entity).toEqual({ id: dana.id, kind: "person", name: "Dana" });
  });

  test("a mention that was superseded does not count", async () => {
    const dana = await entity("person", "Dana");
    await mention(dana, await passage("Dana called.", "2026-11-09"));
    const row = await mention(dana, await passage("Dana, or so it was heard.", "2026-11-10"));
    await db().updateTable("mentions").set({ active: false }).where("id", "=", row.id).execute();
    expect(await texts(`entity=${dana.id}`)).toEqual(["Dana called."]);
  });

  test("filters and no words: the newest matching moments, nothing marked", async () => {
    const dana = await entity("person", "Dana");
    const older = await passage("Dana came by.", "2026-11-10");
    const newer = await passage("Lunch with Dana.", "2026-11-20");
    const middle = await passage("Dana wrote.", "2026-11-15");
    for (const at of [older, newer, middle]) await mention(dana, at);
    await passage("The tax return.", "2026-11-21");
    await setKind(middle, "voice");

    const found = await find(`entity=${dana.id}`);
    expect(found.query).toBe("");
    expect(found.results.map((result) => result.text)).toEqual(["Lunch with Dana.", "Dana wrote.", "Dana came by."]);
    expect(found.results.map((result) => result.matched)).toEqual(["words", "words", "words"]);
    expect(found.results[0]!.highlight).toEqual([{ text: "Lunch with Dana.", hit: false }]);

    expect(await texts("q=%20%20&kind=voice")).toEqual(["Dana wrote."]);
    expect(await texts("from=2026-11-15&to=2026-11-20")).toEqual(["Lunch with Dana.", "Dana wrote."]);
    expect(await texts(`entity=${dana.id}&kind=text&to=2026-11-19`)).toEqual(["Dana came by."]);
    // Neither words nor filters is still nothing.
    expect(await texts("q=")).toEqual([]);
  });

  test("an archived entry and a replaced moment stay out, with or without words", async () => {
    const archived = await passage("Archived.", "2026-11-10");
    const replaced = await passage("Replaced.", "2026-11-11");
    await passage("Standing.", "2026-11-12");
    await db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", archived.entry.id).execute();
    await db().updateTable("moments").set({ active: false }).where("id", "=", replaced.moment.id).execute();
    expect(await texts("kind=text")).toEqual(["Standing."]);
  });

  test("the moments of one entry come in reading order, and only so many come back", async () => {
    const long = await passage("First.", "2026-11-20");
    const { id: _id, embedding: _embedding, tsv: _tsv, ...first } = (await db().selectFrom("moments").selectAll().where("id", "=", long.moment.id).executeTakeFirstOrThrow()) as Record<string, unknown> & { id: number };
    await db().insertInto("moments").values({ ...first, position: 1, text: "Second." } as never).execute();
    for (let index = 0; index < SEARCH_LIMIT; index += 1) await passage(`Older ${index}.`, "2026-11-01");
    const found = await texts("kind=text");
    expect(found.slice(0, 2)).toEqual(["First.", "Second."]);
    expect(found).toHaveLength(SEARCH_LIMIT);
  });

  test("no words asks no model, and similar meanings keep to the filter too", async () => {
    const embedding = new FakeEmbedding();
    await ai.with({ embedding }, async () => {
      await process(await textEntry("zzzz zzzz zzzz buzzing", "2026-11-10"));
      await process(await textEntry("zzzz zzzz zzzz buzzing again", "2026-11-20"));
      const before = embedding.purposes.length;
      expect(await texts("kind=text")).toHaveLength(2);
      expect(embedding.purposes).toHaveLength(before);

      const dana = await entity("person", "Dana");
      const last = await db().selectFrom("moments").innerJoin("entries", "entries.id", "moments.entry_id").selectAll("moments").where("entries.occurred_on", "=", "2026-11-20").where("moments.active", "=", true).executeTakeFirstOrThrow();
      await mention(dana, { entry: { id: last.entry_id }, moment: last } as never, "buzzing");
      expect(await texts(`q=zzz&entity=${dana.id}`)).toEqual(["zzzz zzzz zzzz buzzing again"]);
    });
  });

  test("one that does not exist is refused in a plain sentence", async () => {
    for (const id of ["999999", "dana", "-1", "1.5", "99999999999999999999"]) {
      const response = await api.get(`/api/search?q=hello&entity=${id}`);
      expect([id, response.status, response.json.message]).toEqual([id, 422, "That person or thing is not in your journal."]);
    }
  });

  test("a short moment is shown whole, and a long one says where it was cut", async () => {
    const shown = async (words: string) => (await find(`q=${words}`)).results[0]!.highlight.map((piece) => piece.text).join("");
    const short = "A card from Tomas, a drawing of the pond … with everything labelled. And that is all there is.";
    await passage(short, "2026-11-10");
    expect(await shown("pond")).toBe(short);
    expect((await find("q=pond")).results[0]!.highlight.filter((piece) => piece.hit)).toEqual([{ text: "pond", hit: true }]);

    const filler = (n: number) => Array.from({ length: n }, (_, index) => `Sentence number ${index} went on about nothing much at all.`).join(" ");
    const long = `${filler(12)} Then a heron landed on the roof. ${filler(12)}`;
    await passage(long, "2026-11-11");
    const cut = await shown("heron");
    expect(cut).toMatch(/^… .*heron.* …$/);
    expect(long).toContain(cut.slice(2, -2));
  });
});
