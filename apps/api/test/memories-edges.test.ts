import { beforeEach, describe, expect, test } from "vitest";
import { currentOtp } from "../src/auth/users";
import { db } from "../src/db";
import { Client, PASSWORD, client, createOwner, type Owner } from "./support/helpers";
import { passage, resetPhase2, rows, suggestion } from "./support/phase2";

// The edge paths of core memories made by hand, found in review: what a goal
// accepted again may and may not change, what a passage must be, and what
// happens when two requests arrive together.

const supersede = (momentId: number) => db().updateTable("moments").set({ active: false, superseded_at: new Date() }).where("id", "=", momentId).execute();
const archiveEntry = (entryId: number) => db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", entryId).execute();

describe("goals accepted again", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("reviving a goal's memory never changes the statement or kind you wrote", async () => {
    const at = await passage("I want a boat of my own one day.");
    const goal = await suggestion("goal", "Buy a boat", { at, quote: "I want a boat of my own one day." });
    const id = (await api.post(`/api/suggestions/${goal.id}/accept`)).json.suggestion.result.core_memory_id;
    await api.patch(`/api/memories/${id}`, { statement: "A boat of my own is the dream", kind: "identity" });
    await api.post(`/api/suggestions/${goal.id}/reopen`);

    const again = await api.post(`/api/suggestions/${goal.id}/accept`, { changes: { title: "Buy a sailing boat" } });
    expect(again.json.suggestion.result.core_memory_id).toBe(id);
    expect((await api.get(`/api/memories/${id}`)).json.memory).toMatchObject({ statement: "A boat of my own is the dream", kind: "identity", life_cycle: "active" });
  });

  test("a goal with a moment but no quote stands on the moment's own words, once", async () => {
    const at = await passage("Something about boats and water.");
    const goal = await suggestion("goal", "Buy a boat", { at, quote: null });
    const id = (await api.post(`/api/suggestions/${goal.id}/accept`)).json.suggestion.result.core_memory_id;
    expect((await api.get(`/api/memories/${id}`)).json.evidence.map((row: any) => row.quote)).toEqual(["Something about boats and water."]);

    await api.post(`/api/suggestions/${goal.id}/reopen`);
    await api.post(`/api/suggestions/${goal.id}/accept`, { changes: { title: "Buy a sailing boat" } });
    expect((await api.get(`/api/memories/${id}`)).json.evidence.map((row: any) => row.quote)).toEqual(["Something about boats and water."]);
  });

  test("a goal whose quote is not in its passage quotes the whole passage instead", async () => {
    const at = await passage("Thinking of the sea again.");
    const goal = await suggestion("goal", "Live by the sea", { at, quote: "I will live by the sea" });
    const id = (await api.post(`/api/suggestions/${goal.id}/accept`)).json.suggestion.result.core_memory_id;
    expect((await api.get(`/api/memories/${id}`)).json.evidence.map((row: any) => row.quote)).toEqual(["Thinking of the sea again."]);
  });

  test("a passage that is no longer the current reading is not added to a goal", async () => {
    const replaced = await passage("I want to learn the piano.");
    await supersede(replaced.moment.id);
    const first = await suggestion("goal", "Learn the piano", { at: replaced });
    const bare = (await api.post(`/api/suggestions/${first.id}/accept`)).json.suggestion.result.core_memory_id;
    expect((await api.get(`/api/memories/${bare}`)).json.evidence).toEqual([]);

    const at = await passage("I want to learn the violin.");
    const goal = await suggestion("goal", "Learn the violin", { at });
    const id = (await api.post(`/api/suggestions/${goal.id}/accept`)).json.suggestion.result.core_memory_id;
    await api.post(`/api/suggestions/${goal.id}/reopen`);
    await supersede(at.moment.id);
    await api.post(`/api/suggestions/${goal.id}/accept`);
    const page = (await api.get(`/api/memories/${id}`)).json;
    expect(page.evidence).toHaveLength(1);
    expect(page.evidence[0].current).toBe(false);
  });
});

describe("what a core memory stands on", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("the last supporting passage cannot be removed, even with a contradicting one left", async () => {
    const yes = await passage("I'm a morning person.", "2026-09-01");
    const no = await passage("Not a morning person at all.", "2026-11-01");
    const id = (await api.post("/api/memories", { moment_id: yes.moment.id, statement: "Morning person", kind: "identity" })).json.memory.id;
    const added = await api.post(`/api/memories/${id}/evidence`, { moment_id: no.moment.id, stance: "contradicts" });
    const supporting = added.json.evidence.find((row: any) => row.stance === "supports");

    const refused = await api.delete(`/api/memories/${id}/evidence/${supporting.id}`);
    expect([refused.status, refused.json.error, refused.json.message]).toEqual([
      409,
      "last_evidence",
      "A core memory needs at least one passage that supports it. Add another before removing this one, or archive the memory.",
    ]);
    expect(await rows("evidence")).toBe(2);

    // The contradicting one can go; the dates come from what remains.
    const contradicting = added.json.evidence.find((row: any) => row.stance === "contradicts");
    const removed = await api.delete(`/api/memories/${id}/evidence/${contradicting.id}`);
    expect(removed.json.memory).toMatchObject({ first_seen_on: "2026-09-01", last_seen_on: "2026-09-01", evidence_count: 1 });
  });

  test("the same passage with the other stance is refused, saying how it is already there", async () => {
    const at = await passage("I love early mornings.");
    const id = (await api.post("/api/memories", { moment_id: at.moment.id, statement: "I love mornings", kind: "identity" })).json.memory.id;
    const refused = await api.post(`/api/memories/${id}/evidence`, { moment_id: at.moment.id, stance: "contradicts" });
    expect([refused.status, refused.json.message]).toEqual([409, "That passage is already here, as supporting it."]);

    const other = await passage("Hate mornings. Always have.");
    await api.post(`/api/memories/${id}/evidence`, { moment_id: other.moment.id, stance: "contradicts" });
    const again = await api.post(`/api/memories/${id}/evidence`, { moment_id: other.moment.id, stance: "supports" });
    expect([again.status, again.json.message]).toEqual([409, "That passage is already here, as saying the opposite."]);
    expect(await rows("evidence")).toBe(2);
  });

  test("a passage from an archived entry is refused, and archiving an entry later leaves memories as they are", async () => {
    const hidden = await passage("Words in an archived entry.");
    await archiveEntry(hidden.entry.id);
    const kept = await passage("Words that stay.");
    const id = (await api.post("/api/memories", { moment_id: kept.moment.id, statement: "Kept", kind: "opinion" })).json.memory.id;

    const sentence = "That entry is archived. Bring it back before remembering from it.";
    const created = await api.post("/api/memories", { moment_id: hidden.moment.id, statement: "Hidden", kind: "opinion" });
    expect([created.status, created.json.message]).toEqual([422, sentence]);
    const added = await api.post(`/api/memories/${id}/evidence`, { moment_id: hidden.moment.id });
    expect([added.status, added.json.message]).toEqual([422, sentence]);

    // Evidence that was already there when its entry is archived stays, shown as it is.
    await archiveEntry(kept.entry.id);
    expect((await api.get("/api/status")).json.counts.core_memories).toBe(1);
    expect((await api.get("/api/memories")).json.memories.map((row: any) => row.id)).toEqual([id]);
    expect((await api.get(`/api/memories/${id}`)).json.evidence).toEqual([expect.objectContaining({ quote: "Words that stay.", current: true })]);
  });
});

describe("two requests at once, and requests that fail halfway", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("the same memory sent twice at once is made once", async () => {
    const at = await passage("I want to swim in the sea every week.");
    const body = { moment_id: at.moment.id, statement: "Swim in the sea every week", kind: "habit" };
    const [one, two] = await Promise.all([api.post("/api/memories", body), api.post("/api/memories", body)]);
    expect([one.status, two.status].sort()).toEqual([200, 201]);
    expect(one.json.memory.id).toBe(two.json.memory.id);
    expect(await rows("core_memories")).toBe(1);
    expect(await rows("evidence")).toBe(1);

    // Sent again later, it is still the same one; once archived, a new one may be made.
    expect((await api.post("/api/memories", body)).status).toBe(200);
    await api.patch(`/api/memories/${one.json.memory.id}`, { archived: true });
    expect((await api.post("/api/memories", body)).status).toBe(201);
  });

  test("removing the last two passages at once leaves one", async () => {
    const one = await passage("Painted this morning.");
    const two = await passage("Painted again tonight.");
    const id = (await api.post("/api/memories", { moment_id: one.moment.id, statement: "I paint", kind: "habit" })).json.memory.id;
    const [a, b] = (await api.post(`/api/memories/${id}/evidence`, { moment_id: two.moment.id })).json.evidence;
    const results = await Promise.all([api.delete(`/api/memories/${id}/evidence/${a.id}`), api.delete(`/api/memories/${id}/evidence/${b.id}`)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await rows("evidence")).toBe(1);
  });

  test("a level sent with archived: true changes nothing at all", async () => {
    const at = await passage("Family dinners on Sunday.");
    const id = (await api.post("/api/memories", { moment_id: at.moment.id, statement: "Sunday dinners matter", kind: "habit" })).json.memory.id;
    const refused = await api.patch(`/api/memories/${id}`, { statement: "Changed", archived: true, level: 4 });
    expect(refused.status).toBe(422);
    const page = (await api.get(`/api/memories/${id}`)).json;
    expect(page.memory).toMatchObject({ statement: "Sunday dinners matter", life_cycle: "active", level: 3 });
    expect(page.level_changes).toHaveLength(1);
  });

  test("more than one archive and bring-back cycle restores the level each time", async () => {
    const at = await passage("Reading before bed.");
    const id = (await api.post("/api/memories", { moment_id: at.moment.id, statement: "I read before bed", kind: "habit" })).json.memory.id;
    await api.patch(`/api/memories/${id}`, { level: 4 });
    await api.patch(`/api/memories/${id}`, { archived: true });
    expect((await api.patch(`/api/memories/${id}`, { archived: false })).json.memory.level).toBe(4);
    await api.patch(`/api/memories/${id}`, { level: 2 });
    await api.patch(`/api/memories/${id}`, { archived: true });
    const back = await api.patch(`/api/memories/${id}`, { archived: false });
    expect(back.json.memory.level).toBe(2);
    expect(back.json.level_changes.map((row: any) => [row.old_level, row.new_level])).toEqual([
      [null, 3],
      [3, 4],
      [4, 0],
      [0, 4],
      [4, 2],
      [2, 0],
      [0, 2],
    ]);
  });
});

describe("the phone's bearer session", () => {
  let owner: Owner;

  beforeEach(async () => {
    await resetPhase2();
    owner = await createOwner();
  });

  test("works on every changing route without a CSRF token", async () => {
    const phone = await client();
    const signedIn = await phone.app.inject({ method: "POST", url: "/api/session", payload: { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret), session: "token" } });
    phone.bearer = signedIn.json().token;
    const one = await passage("Walked to the lighthouse.");
    const two = await passage("Lighthouse again, at dawn.");

    const made = await phone.post("/api/memories", { moment_id: one.moment.id, statement: "I walk to the lighthouse", kind: "habit" });
    expect(made.status).toBe(201);
    const id = made.json.memory.id;
    const added = await phone.post(`/api/memories/${id}/evidence`, { moment_id: two.moment.id });
    expect(added.status).toBe(201);
    expect((await phone.patch(`/api/memories/${id}`, { level: 4 })).status).toBe(200);
    expect((await phone.patch(`/api/memories/${id}/evidence/${added.json.evidence[0].id}`, { note: "The first walk" })).status).toBe(200);
    expect((await phone.delete(`/api/memories/${id}/evidence/${added.json.evidence[1].id}`)).status).toBe(200);
    expect((await phone.patch(`/api/memories/${id}`, { archived: true })).status).toBe(200);
  });
});
