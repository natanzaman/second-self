import type pg from "pg";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { db, getPool } from "../src/db";
import { updateEvent, updateTask } from "../src/domain/actions";
import { mergeEntities, updateEntity } from "../src/domain/entities";
import { addInput, createEntry, setArchived } from "../src/domain/entries";
import { createTrack, markDay } from "../src/domain/tracks";
import { Client, client, count, createOwner, reload, textEntry } from "./support/helpers";
import { wait } from "./support/gated";
import { mediaFiles } from "./support/media-files";
import { entity, mention, passage, reloadEntity, reloadEvent, reloadTask, resetPhase2 } from "./support/phase2";

// Two writes at once. The other write is played by a plain connection that has
// changed the row and not yet committed, so the code under test always meets it
// half way: it must wait for it, and then build on what it finds.

let other: pg.PoolClient;

/** Runs `mine` while the other write is open, commits the other once `mine` is waiting on it, and returns how `mine` ended. */
async function against<T>(theirs: () => Promise<unknown>, mine: () => Promise<T>): Promise<T> {
  await other.query("BEGIN");
  await theirs();
  const running = mine();
  running.catch(() => undefined); // looked at below
  await wait(150);
  await other.query("COMMIT");
  return running;
}

beforeEach(async () => {
  await resetPhase2();
  other = await getPool().connect();
});

afterEach(async () => {
  await other.query("ROLLBACK");
  other.release();
});

describe("an edit keeps what another edit just saved", () => {
  test("a task reopened while its title changes stays open, with nothing said about how it was done", async () => {
    const task = await db().insertInto("tasks").values({ title: "Call Dana", status: "done", done_at: new Date(), done_source: "you" }).returningAll().executeTakeFirstOrThrow();
    await against(
      () => other.query("UPDATE tasks SET status = 'open', done_at = NULL, done_source = NULL WHERE id = $1", [task.id]),
      () => updateTask(task.id, { title: "Ring Dana" }),
    );
    expect(await reloadTask(task.id)).toMatchObject({ title: "Ring Dana", status: "open", done_at: null, done_source: null });
  });

  test("a schedule item moved while its title changes stays moved", async () => {
    const event = await db().insertInto("events").values({ title: "Dentist", date: "2026-12-01" }).returningAll().executeTakeFirstOrThrow();
    await against(
      () => other.query("UPDATE events SET date = '2026-12-05' WHERE id = $1", [event.id]),
      () => updateEvent(event.id, { title: "The dentist" }),
    );
    expect(await reloadEvent(event.id)).toMatchObject({ title: "The dentist", date: "2026-12-05" });
  });

  test("a note on a day does not put back the amount it had before", async () => {
    const track = await createTrack({ kind: "daily", title: "Water", started_on: "2026-12-01", target_per_day: 8 }, "2026-12-03");
    await markDay(track.id, "2026-12-03", { amount: 3 }, "2026-12-03");
    const marked = await against(
      async () => {
        await other.query("SELECT id FROM tracks WHERE id = $1 FOR UPDATE", [track.id]);
        await other.query("UPDATE track_days SET amount = 6 WHERE track_id = $1", [track.id]);
      },
      () => markDay(track.id, "2026-12-03", { note: "A hot day" }, "2026-12-03"),
    );
    expect(marked).toMatchObject({ amount: 6, note: "A hot day" });
  });

  test("a person renamed while their relation changes keeps the new name", async () => {
    const dana = await entity("person", "Dana");
    await against(
      () => other.query("UPDATE entities SET name = 'Dana Levi' WHERE id = $1", [dana.id]),
      () => updateEntity(dana.id, { relation: "sister" }),
    );
    expect(await reloadEntity(dana.id)).toMatchObject({ name: "Dana Levi", relation: "sister" });
  });
});

describe("merging two people both ways at once", () => {
  test("a merge that meets the opposite one is refused, and one person is left standing", async () => {
    const one = await entity("person", "One");
    const two = await entity("person", "Two");
    await expect(
      against(
        () => other.query("UPDATE entities SET merged_into_id = $1 WHERE id = $2", [one.id, two.id]),
        () => mergeEntities(one.id, two.id),
      ),
    ).rejects.toMatchObject({ status: 422 });
    expect((await reloadEntity(one.id)).merged_into_id).toBeNull();
  });

  test("of two opposite merges sent together, exactly one wins", async () => {
    const one = await entity("person", "One");
    const two = await entity("person", "Two");
    const ended = await Promise.allSettled([mergeEntities(one.id, two.id), mergeEntities(two.id, one.id)]);
    expect(ended.map((end) => end.status).sort()).toEqual(["fulfilled", "rejected"]);
    const standing = [await reloadEntity(one.id), await reloadEntity(two.id)].filter((row) => row.merged_into_id === null);
    expect(standing).toHaveLength(1);
  });
});

describe("saving one upload", () => {
  let api: Client;
  let signedId: string;
  let fileId: number;

  beforeEach(async () => {
    api = await client();
    await api.signIn(await createOwner());
    signedId = await api.upload(mediaFiles.tone(), "audio/mp4");
    fileId = (await db().selectFrom("files").select("id").orderBy("id", "desc").executeTakeFirstOrThrow()).id;
  });

  const saveAsset = async (entryId: number, clientUid: string | null = null): Promise<number> => {
    const { rows } = await other.query("INSERT INTO assets (entry_id, kind, position, client_uid) VALUES ($1, 'audio', 1, $2) RETURNING id", [entryId, clientUid]);
    await other.query("UPDATE files SET asset_id = $1 WHERE id = $2", [rows[0].id, fileId]);
    return Number(rows[0].id);
  };
  const fileOwner = async () => (await db().selectFrom("files").select("asset_id").where("id", "=", fileId).executeTakeFirstOrThrow()).asset_id;

  test("an upload another input has just taken is refused, and stays with that input", async () => {
    const entry = await textEntry("The first.");
    let taken = 0;
    await expect(
      against(
        async () => (taken = await saveAsset(entry.id)),
        () => createEntry({ inputs: [{ signed_id: signedId }] }),
      ),
    ).rejects.toMatchObject({ status: 422 });
    expect(await fileOwner()).toBe(taken);
    expect(await count("entries")).toBe(1);
  });

  test("the same upload twice in one entry is refused", async () => {
    const sent = await api.post("/api/entries", { inputs: [{ signed_id: signedId }, { signed_id: signedId }] });
    expect(sent.status).toBe(422);
    expect(await count("entries")).toBe(0);
    expect(await fileOwner()).toBeNull();
  });

  test("an addition sent twice at once is added once, and both are told it is saved", async () => {
    const entry = await textEntry("The first.");
    const result = await against(
      async () => {
        await other.query("SELECT id FROM entries WHERE id = $1 FOR UPDATE", [entry.id]);
        await saveAsset(entry.id, "outbox-1");
      },
      () => addInput(entry.id, { signed_id: signedId, client_uid: "outbox-1" }),
    );
    expect([result.added, result.entry.id]).toEqual([false, entry.id]);
    expect(await count("assets")).toBe(2);
  });

  test("an entry sent twice at once is saved once, and both are told it is saved", async () => {
    let saved = 0;
    const result = await against(
      async () => {
        await other.query("LOCK TABLE files IN ACCESS EXCLUSIVE MODE");
        const { rows } = await other.query("INSERT INTO entries (kind, occurred_on, client_uid) VALUES ('voice', '2026-12-01', 'outbox-2') RETURNING id");
        saved = Number(rows[0].id);
        await saveAsset(saved);
      },
      () => createEntry({ client_uid: "outbox-2", inputs: [{ signed_id: signedId }] }),
    );
    expect([result.created, result.entry.id]).toEqual([false, saved]);
  });
});

test("an entry is archived together with the recount of the people in it, never before", async () => {
  const at = await passage("Lunch with Dana.");
  const dana = await entity("person", "Dana");
  await mention(dana, at);
  let halfWay: Date | null = null;
  await other.query("BEGIN");
  await other.query("SELECT id FROM entities WHERE id = $1 FOR UPDATE", [dana.id]);
  const running = setArchived(at.entry, true);
  await wait(150);
  halfWay = (await reload(at.entry)).archived_at;
  await other.query("COMMIT");
  expect((await running).archived_at).not.toBeNull();
  expect(halfWay).toBeNull();
  expect((await reloadEntity(dana.id)).mention_count).toBe(0);
});
