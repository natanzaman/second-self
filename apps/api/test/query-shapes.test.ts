import pg from "pg";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db, getPool } from "../src/db";
import type { EntityRow, SuggestionRow } from "../src/db/schema";
import { entityCounts, listEntities, survivor, survivors } from "../src/domain/entities";
import { liveEntities, recomputeLinks } from "../src/domain/extraction";
import { entryDetail } from "../src/domain/present";
import { presentSuggestions } from "../src/domain/suggestions";
import { appendTranscript } from "../src/domain/transcripts";
import { monthSpendUsd } from "../src/pipeline/budget";
import { summaryBasis } from "../src/pipeline/connect";
import { entity, link, mention, passage, reloadSuggestion, resetPhase2, suggestion } from "./support/phase2";

// Reads that were one query per row, or that carried every embedding along,
// answer as before in a few small queries.

beforeEach(resetPhase2);
afterEach(() => void vi.restoreAllMocks());

/** The SQL sent while `work` runs. */
async function queriesOf(work: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(pg.Client.prototype, "query");
  try {
    await work();
    return (spy.mock.calls as unknown[][]).map(([query]) => (typeof query === "string" ? query : (query as { text: string }).text));
  } finally {
    spy.mockRestore();
  }
}

const mergeInto = (from: EntityRow, into: EntityRow) => db().updateTable("entities").set({ merged_into_id: into.id }).where("id", "=", from.id).execute();
const everyone = async (count: number) => {
  const made: EntityRow[] = [];
  for (let n = 0; n < count; n++) made.push(await entity("person", `Person ${n}`));
  return made;
};

describe("survivors", () => {
  test("each id leads to the end of its own chain of merges", async () => {
    const [a, b, c, d, alone] = await everyone(5);
    await mergeInto(a!, b!);
    await mergeInto(b!, c!);
    await mergeInto(d!, c!);
    const found = await survivors([a!.id, b!.id, c!.id, d!.id, alone!.id]);
    expect([...found].map(([id, row]) => [id, row.name]).sort()).toEqual([
      [a!.id, "Person 2"], [b!.id, "Person 2"], [c!.id, "Person 2"], [d!.id, "Person 2"], [alone!.id, "Person 4"],
    ]);
    const { embedding: _embedding, embedding_model: _model, ...fields } = await db().selectFrom("entities").selectAll().where("id", "=", c!.id).executeTakeFirstOrThrow();
    expect(await survivor(a!.id)).toEqual(fields);
  });

  test("a loop of merges ends after twenty steps, and a missing id is not found", async () => {
    const [a, b, c] = await everyone(3);
    await mergeInto(a!, b!);
    await mergeInto(b!, c!);
    await mergeInto(c!, a!);
    // Twenty steps round a loop of three, from the first: two past a whole number of turns.
    expect((await survivor(a!.id)).id).toBe(c!.id);
    await expect(survivors([a!.id, 999_999])).rejects.toMatchObject({ status: 404 });
    await expect(survivor(Number.NaN)).rejects.toMatchObject({ status: 404 });
    expect((await survivors([])).size).toBe(0);
  });

  test("a page of suggestions names each survivor, in as many queries as one suggestion takes", async () => {
    const people = await everyone(6);
    await mergeInto(people[0]!, people[1]!);
    await mergeInto(people[1]!, people[2]!);
    const rows: SuggestionRow[] = [];
    for (const person of people) rows.push(await reloadSuggestion((await suggestion("question", `Who is ${person.name}?`, { entity: person })).id));
    const one = await queriesOf(() => presentSuggestions(rows.slice(0, 1)));
    const all = await queriesOf(() => presentSuggestions(rows));
    expect(all.length).toBe(one.length);
    expect((await presentSuggestions(rows)).map((row) => row.entity?.name)).toEqual(["Person 2", "Person 2", "Person 2", "Person 3", "Person 4", "Person 5"]);
  });
});

describe("an entry in full", () => {
  test("shows the current transcript and how many versions there are, without reading the others or any embedding", async () => {
    const at = await passage("I met Dana.");
    await appendTranscript({ asset: { id: at.moment.asset_id, entry_id: at.entry.id }, source: "user", text: "I met Dana twice." });
    await appendTranscript({ asset: { id: at.moment.asset_id, entry_id: at.entry.id }, source: "user", text: "I met Dana three times." });

    const detail = await entryDetail(at.entry);
    expect(detail.inputs).toHaveLength(1);
    expect(detail.inputs[0]!.transcript).toMatchObject({ version: 3, versions: 3, text: "I met Dana three times.", current: true });
    expect(detail.inputs[0]!.moments).toEqual([
      { id: at.moment.id, position: 0, start_char: 0, end_char: 11, start_ms: null, end_ms: null, text: "I met Dana.", label: null, mentions: [], items: [], memories: [] },
    ]);

    const queries = await queriesOf(() => entryDetail(at.entry));
    expect(queries.filter((query) => /select \* from "moments"/.test(query))).toEqual([]);
    expect(queries.filter((query) => /select \* from "transcripts"/.test(query) && !query.includes('"current"'))).toEqual([]);
  });
});

test("entities handed about by the passes carry no embedding", async () => {
  await everyone(1);
  expect(Object.keys((await liveEntities("person"))[0]!)).not.toContain("embedding");
});

describe("links", () => {
  /** What the links should be, worked out one pair at a time from the rows. */
  async function expected(ids: number[]): Promise<unknown[]> {
    const { rows } = await getPool().query<{ entity_id: number; moment_id: number; occurred_on: string }>(
      `SELECT DISTINCT m.entity_id, m.moment_id, e.occurred_on FROM mentions m JOIN moments mo ON mo.id = m.moment_id JOIN entries e ON e.id = m.entry_id
       WHERE m.active AND mo.active AND e.archived_at IS NULL`,
    );
    const all = [...new Set(rows.map((row) => row.entity_id))].sort((a, b) => a - b);
    const of = (id: number) => rows.filter((row) => row.entity_id === id);
    const result: unknown[] = [];
    for (const a of all) {
      for (const b of all) {
        if (a >= b || !(ids.includes(a) || ids.includes(b))) continue;
        const both = of(a).filter((row) => of(b).some((other) => other.moment_id === row.moment_id));
        if (both.length === 0) continue;
        const share = both.length / (of(a).length + of(b).length - both.length);
        result.push({ a_id: a, b_id: b, strength: Math.round(share * 1000) / 1000, together_count: both.length, last_seen_on: both.map((row) => row.occurred_on).sort().at(-1) });
      }
    }
    return result;
  }
  const stored = () => db().selectFrom("links").select(["a_id", "b_id", "strength", "together_count", "last_seen_on"]).orderBy("a_id").orderBy("b_id").execute();

  test("every pair is counted from the mentions that stand, and a pair none supports drops to nothing", async () => {
    const [a, b, c, d, e] = await everyone(5);
    const days = ["2026-11-20", "2026-11-22", "2026-11-21", "2026-11-25", "2026-11-26"];
    const at = [];
    for (const day of days) at.push(await passage("Person 0 Person 1 Person 2 Person 3 Person 4", day));
    for (const [who, where] of [[a, 0], [b, 0], [a, 1], [b, 1], [c, 1], [a, 2], [d, 2], [c, 3], [a, 3], [b, 4], [d, 4]] as const) await mention(who!, at[where]!);
    await mention(a!, at[0]!, "Person"); // said twice in one moment, which counts once
    // A superseded mention, and an entry since archived.
    await db().updateTable("mentions").set({ active: false }).where("entity_id", "=", c!.id).where("moment_id", "=", at[3]!.moment.id).execute();
    await db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", at[4]!.entry.id).execute();
    await link(a!, b!, { strength: 0.9, together: 9, lastSeen: "2026-01-01" });
    await link(a!, e!, { strength: 0.9, together: 9, lastSeen: "2026-01-01" });
    await link(d!, e!, { strength: 0.4, together: 2, lastSeen: "2026-01-02" }); // neither is asked about

    const ids = [a!.id, b!.id, c!.id, a!.id];
    const queries = await queriesOf(() => recomputeLinks(ids));
    const now = await stored();
    expect(now.filter((row) => row.b_id !== e!.id)).toEqual(await expected(ids));
    expect(now.filter((row) => row.b_id === e!.id)).toEqual([
      { a_id: a!.id, b_id: e!.id, strength: 0, together_count: 0, last_seen_on: "2026-01-01" },
      { a_id: d!.id, b_id: e!.id, strength: 0.4, together_count: 2, last_seen_on: "2026-01-02" },
    ]);
    expect(queries.length).toBeLessThanOrEqual(5);

    // Again, with nothing changed, and with nothing to do.
    await recomputeLinks(ids);
    expect(await stored()).toEqual(now);
    expect(await queriesOf(() => recomputeLinks([]))).toEqual([]);
  });
});

test("the list and the counts leave out the merged, the archived and the unmentioned", async () => {
  const [a, b, c, d] = await everyone(4);
  const sailing = await entity("interest", "sailing");
  const at = await passage("Person 0 Person 1 Person 2 sailing");
  for (const one of [a!, a!, b!, c!, sailing]) await mention(one, at);
  await mergeInto(b!, a!);
  await db().updateTable("entities").set({ archived_at: new Date() }).where("id", "=", c!.id).execute();
  expect(d!.id).toBeGreaterThan(0); // never mentioned
  expect((await listEntities({ kind: "person" })).map((row) => [row.name, row.mention_count, row.entry_count])).toEqual([["Person 0", 2, 1]]);
  expect((await listEntities({ archived: true })).map((row) => row.name)).toEqual(["Person 2"]);
  expect(await entityCounts()).toEqual({ people: 1, interests: 1 });
});

describe("indexes on pipeline_runs", () => {
  beforeEach(async () => {
    const { entry } = await passage("An entry.");
    await getPool().query(
      `INSERT INTO pipeline_runs (entry_id, pass, status, rule_version, trigger, output, cost_usd, created_at)
       SELECT $1, 'connect', 'succeeded', 'connect@1', 'process',
         jsonb_build_object('summaries', jsonb_build_array(jsonb_build_object('entity_id', n % 500, 'mention_count', n))), 0.01, now() - (5000 - n) * interval '1 hour'
       FROM generate_series(1, 5000) n`,
      [entry.id],
    );
    await getPool().query("ANALYZE pipeline_runs");
  });

  /** Runs `work`, and has Postgres explain the one query it sends to pipeline_runs. */
  async function planOf(work: () => Promise<unknown>): Promise<string> {
    const spy = vi.spyOn(pg.Client.prototype, "query");
    await work();
    const sent = (spy.mock.calls as unknown[][])
      .map(([query, values]) => (typeof query === "string" ? { text: query, values: values as unknown[] } : (query as { text: string; values: unknown[] })))
      .filter((query) => query.text.includes("pipeline_runs"));
    spy.mockRestore();
    expect(sent).toHaveLength(1);
    const { rows } = await getPool().query<{ "QUERY PLAN": string }>(`EXPLAIN ${sent[0]!.text}`, sent[0]!.values);
    return rows.map((row) => row["QUERY PLAN"]).join("\n");
  }

  test("the newest run that wrote an entity's summary is found by index, and so is there being none", async () => {
    const sheet = (id: number) => ({ id, summary: "Someone.", summary_rule_version: "connect@1" });
    expect(await summaryBasis(sheet(7), "connect@1")).toMatchObject({ mention_count: 4507 });
    expect(await summaryBasis(sheet(9999), "connect@1")).toBeNull();
    const { rows } = await sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes WHERE indexname = 'index_pipeline_runs_on_connect_output'`.execute(db());
    expect(rows[0]!.indexdef).toContain("? 'summaries'"); // not the other connect runs, whose every link would be indexed
    for (const id of [7, 9999]) expect(await planOf(() => summaryBasis(sheet(id), "connect@1"))).toContain("index_pipeline_runs_on_connect_output");
  });

  test("the month's spend is summed from an index", async () => {
    expect(await planOf(() => monthSpendUsd())).toContain("index_pipeline_runs_on_created_at");
  });
});
