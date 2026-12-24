import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { beforeEach, describe, expect, test } from "vitest";
import { currentOtp } from "../src/auth/users";
import { db } from "../src/db";
import { buildApp } from "../src/http/app";
import { Client, PASSWORD, client, createOwner, type Owner } from "./support/helpers";
import { passage, resetPhase2, rows, suggestion } from "./support/phase2";

// "Remember this": a core memory made by hand from any passage, standing on the
// passages it came from. Nothing here is automatic.

function journalFromExport(data: Buffer): any {
  const dir = mkdtempSync(path.join(os.tmpdir(), "export-"));
  try {
    writeFileSync(path.join(dir, "export.zip"), data);
    execFileSync("unzip", ["-q", path.join(dir, "export.zip"), "journal.json", "-d", dir]);
    return JSON.parse(readFileSync(path.join(dir, "journal.json"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const changesOf = (id: number) => db().selectFrom("level_changes").selectAll().where("core_memory_id", "=", id).orderBy("id").execute();

describe("remembering a passage", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("makes a core memory from a moment, at Active, marked by you, with the whole moment as its evidence", async () => {
    const at = await passage("Mornings are when I write best. By noon it's gone.", "2026-11-12");

    const made = await api.post("/api/memories", { moment_id: at.moment.id, statement: "Mornings are my best writing hours", kind: "pattern" });
    expect(made.status).toBe(201);
    expect(made.json.memory).toMatchObject({
      statement: "Mornings are my best writing hours",
      kind: "pattern",
      level: 3,
      level_name: "Active",
      level_reason: "Marked by you",
      rule_version: "manual",
      life_cycle: "active",
      verdict: "confirmed",
      first_seen_on: "2026-11-12",
      last_seen_on: "2026-11-12",
      evidence_count: 1,
      origin: { by: "you" },
    });
    expect(made.json.evidence).toEqual([
      expect.objectContaining({
        stance: "supports",
        quote: "Mornings are when I write best. By noon it's gone.",
        note: null,
        moment_id: at.moment.id,
        entry_id: at.entry.id,
        input_id: at.moment.asset_id,
        occurred_on: "2026-11-12",
        current: true,
      }),
    ]);
    expect(made.json.level_changes).toEqual([expect.objectContaining({ old_level: null, new_level: 3, reason: "Marked by you", rule_version: "manual" })]);

    const stored = await db().selectFrom("core_memories").selectAll().executeTakeFirstOrThrow();
    expect(stored).toMatchObject({ level: 3, rule_version: "manual", life_cycle: "active", verdict: "confirmed" });
    expect(await rows("evidence")).toBe(1);

    // The same page reads back.
    const read = await api.get(`/api/memories/${made.json.memory.id}`);
    expect(read.status).toBe(200);
    expect(read.json).toEqual(made.json);
  });

  test("takes an exact quote from the moment, spacing aside, with an optional note", async () => {
    const at = await passage("Long day.  I keep saying yes to\nthings I don't want to do. Then I resent it.");

    const made = await api.post("/api/memories", {
      moment_id: at.moment.id,
      statement: "Says yes to things I don't want to do",
      kind: "pattern",
      quote: "I keep saying yes to things I don't want to do.",
      note: "Third time this month.",
    });
    expect(made.status).toBe(201);
    expect(made.json.evidence[0]).toMatchObject({ quote: "I keep saying yes to things I don't want to do.", note: "Third time this month." });
  });

  test("refuses, in a sentence, what it cannot stand on", async () => {
    const at = await passage("I finished the first draft of the novel.");
    const refused = async (body: unknown) => {
      const response = await api.post("/api/memories", body);
      return [response.status, response.json.message];
    };

    expect(await refused({ moment_id: at.moment.id, statement: "Finished a draft", kind: "accomplishment", quote: "I finished the second draft" })).toEqual([
      422,
      "That quote isn't in the passage. Copy the words exactly as they are there.",
    ]);
    expect(await refused({ moment_id: at.moment.id, statement: "  ", kind: "accomplishment" })).toEqual([422, "Write the statement: one sentence, in your words."]);
    expect(await refused({ moment_id: at.moment.id, kind: "accomplishment" })).toEqual([422, "Write the statement: one sentence, in your words."]);
    expect(await refused({ moment_id: at.moment.id, statement: "Finished a draft", kind: "mood" })).toEqual([422, "Choose one of the kinds."]);
    expect(await refused({ statement: "Finished a draft", kind: "accomplishment" })).toEqual([422, "Say which passage this stands on."]);
    expect(await refused({ moment_id: 999999, statement: "Finished a draft", kind: "accomplishment" })).toEqual([422, "That passage doesn't exist."]);

    // A moment replaced when the entry was read again is kept, but nothing new is built on it.
    await db().updateTable("moments").set({ active: false, superseded_at: new Date() }).where("id", "=", at.moment.id).execute();
    expect(await refused({ moment_id: at.moment.id, statement: "Finished a draft", kind: "accomplishment" })).toEqual([
      422,
      "That passage was replaced when the entry was read again. Open the entry and choose it there.",
    ]);
    expect(await rows("core_memories")).toBe(0);
    expect(await rows("evidence")).toBe(0);
  });

  test("another passage adds to the trail, moves the dates, and the same passage twice is kept once", async () => {
    const middle = await passage("Signed up for the harbour sailing course.", "2026-10-10");
    const later = await passage("Out on the water again. I love this.", "2026-11-20");
    const earlier = await passage("I've always wanted to sail.", "2026-06-01");

    const made = await api.post("/api/memories", { moment_id: middle.moment.id, statement: "I love sailing", kind: "interest" });
    const id = made.json.memory.id;

    const added = await api.post(`/api/memories/${id}/evidence`, { moment_id: later.moment.id, note: "Back out" });
    expect(added.status).toBe(201);
    expect(added.json.memory).toMatchObject({ first_seen_on: "2026-10-10", last_seen_on: "2026-11-20", evidence_count: 2 });

    const first = await api.post(`/api/memories/${id}/evidence`, { moment_id: earlier.moment.id, quote: "I've always wanted to sail." });
    expect(first.json.memory).toMatchObject({ first_seen_on: "2026-06-01", last_seen_on: "2026-11-20", evidence_count: 3 });
    expect(first.json.evidence.map((row: any) => row.occurred_on)).toEqual(["2026-06-01", "2026-10-10", "2026-11-20"]);

    const again = await api.post(`/api/memories/${id}/evidence`, { moment_id: earlier.moment.id, quote: "I've  always wanted to sail." });
    expect(again.status).toBe(200);
    expect(again.json.memory.evidence_count).toBe(3);
    expect(await rows("evidence")).toBe(3);

    const wrong = await api.post(`/api/memories/${id}/evidence`, { moment_id: later.moment.id, quote: "Out on the lake" });
    expect([wrong.status, wrong.json.message]).toEqual([422, "That quote isn't in the passage. Copy the words exactly as they are there."]);
    expect((await api.post("/api/memories/999999/evidence", { moment_id: later.moment.id })).status).toBe(404);
  });

  test("correcting an entry's date moves the first and last days of the memories resting on it", async () => {
    const first = await passage("Mornings are when I write best.", "2026-11-12");
    const later = await passage("Wrote well again this morning.", "2026-11-20");
    const made = (await api.post("/api/memories", { moment_id: first.moment.id, statement: "Mornings are best", kind: "pattern" })).json.memory;
    await api.post(`/api/memories/${made.id}/evidence`, { moment_id: later.moment.id, stance: "supports" });

    expect((await api.patch(`/api/entries/${later.entry.id}`, { occurred_on: "2026-11-02" })).status).toBe(200);
    expect((await api.get(`/api/memories/${made.id}`)).json.memory).toMatchObject({ first_seen_on: "2026-11-02", last_seen_on: "2026-11-12" });
  });

  test("a passage that says the opposite stays visible beside the rest, and does not count as support", async () => {
    const yes = await passage("I'm a morning person, always have been.", "2026-09-01");
    const no = await passage("Slept till ten again. Maybe I'm not a morning person.", "2026-11-01");
    const made = await api.post("/api/memories", { moment_id: yes.moment.id, statement: "I'm a morning person", kind: "identity" });

    const opposite = await api.post(`/api/memories/${made.json.memory.id}/evidence`, { moment_id: no.moment.id, stance: "contradicts", quote: "Maybe I'm not a morning person." });
    expect(opposite.json.evidence.map((row: any) => row.stance)).toEqual(["supports", "contradicts"]);
    expect(opposite.json.memory).toMatchObject({ evidence_count: 2, last_seen_on: "2026-09-01" });
  });

  test("the level is yours to set to Defining, Active or Background, and every change is recorded", async () => {
    const at = await passage("Family comes first. Always.");
    const id = (await api.post("/api/memories", { moment_id: at.moment.id, statement: "Family comes first", kind: "identity" })).json.memory.id;

    const defining = await api.patch(`/api/memories/${id}`, { level: 4 });
    expect(defining.status).toBe(200);
    expect(defining.json.memory).toMatchObject({ level: 4, level_name: "Defining", level_reason: "Set by you", rule_version: "manual" });
    expect(defining.json.level_changes.map((row: any) => [row.old_level, row.new_level, row.reason, row.rule_version])).toEqual([
      [null, 3, "Marked by you", "manual"],
      [3, 4, "Set by you", "manual"],
    ]);

    // Setting the level it already has changes nothing.
    await api.patch(`/api/memories/${id}`, { level: 4 });
    expect(await changesOf(id)).toHaveLength(2);

    for (const level of [1, 0, 5, "high"]) {
      const refused = await api.patch(`/api/memories/${id}`, { level });
      expect([refused.status, refused.json.message]).toEqual([422, "Choose Defining, Active or Background."]);
    }

    const background = await api.patch(`/api/memories/${id}`, { level: 2 });
    expect(background.json.memory).toMatchObject({ level: 2, level_name: "Background" });
    expect(await changesOf(id)).toHaveLength(3);
  });

  test("the statement and kind can be changed; an empty statement cannot", async () => {
    const at = await passage("Ran 5k without stopping for the first time.");
    const id = (await api.post("/api/memories", { moment_id: at.moment.id, statement: "Ran 5k", kind: "accomplishment" })).json.memory.id;

    const edited = await api.patch(`/api/memories/${id}`, { statement: "  Ran 5k without stopping ", kind: "habit" });
    expect(edited.json.memory).toMatchObject({ statement: "Ran 5k without stopping", kind: "habit", level: 3 });
    expect(await changesOf(id)).toHaveLength(1);

    const empty = await api.patch(`/api/memories/${id}`, { statement: "" });
    expect([empty.status, empty.json.message]).toEqual([422, "Write the statement: one sentence, in your words."]);
    expect((await api.patch("/api/memories/999999", { statement: "x" })).status).toBe(404);
  });

  test("archiving sets it to Archive and bringing it back restores the level it had", async () => {
    const at = await passage("I want to live by the sea one day.");
    const id = (await api.post("/api/memories", { moment_id: at.moment.id, statement: "I want to live by the sea", kind: "goal" })).json.memory.id;
    await api.patch(`/api/memories/${id}`, { level: 4 });

    const archived = await api.patch(`/api/memories/${id}`, { archived: true });
    expect(archived.json.memory).toMatchObject({ life_cycle: "archived", level: 0, level_name: "Archive", level_reason: "Archived by you" });
    expect((await api.get("/api/memories")).json).toMatchObject({ memories: [], archived_count: 1 });
    expect((await api.get("/api/memories?archived=1")).json.memories.map((row: any) => row.id)).toEqual([id]);

    // An archived one has no level to set until it is brought back.
    const refused = await api.patch(`/api/memories/${id}`, { level: 3 });
    expect([refused.status, refused.json.message]).toEqual([422, "Bring it back before setting its level."]);

    const back = await api.patch(`/api/memories/${id}`, { archived: false });
    expect(back.json.memory).toMatchObject({ life_cycle: "active", level: 4, level_name: "Defining", level_reason: "Brought back by you" });
    expect(back.json.level_changes.map((row: any) => [row.old_level, row.new_level, row.reason])).toEqual([
      [null, 3, "Marked by you"],
      [3, 4, "Set by you"],
      [4, 0, "Archived by you"],
      [0, 4, "Brought back by you"],
    ]);
    // Archiving twice, or bringing back one that is not archived, changes nothing.
    await api.patch(`/api/memories/${id}`, { archived: false });
    expect(await changesOf(id)).toHaveLength(4);
    // Nothing was deleted along the way.
    expect(await rows("core_memories")).toBe(1);
    expect(await rows("evidence")).toBe(1);
  });

  test("a passage can be removed, but never the last one", async () => {
    const one = await passage("Started learning Portuguese.", "2026-09-01");
    const two = await passage("Portuguese lesson three. Getting the hang of it.", "2026-10-01");
    const made = await api.post("/api/memories", { moment_id: one.moment.id, statement: "Learning Portuguese", kind: "project" });
    const id = made.json.memory.id;
    const added = await api.post(`/api/memories/${id}/evidence`, { moment_id: two.moment.id });
    const [first, second] = added.json.evidence;

    const removed = await api.delete(`/api/memories/${id}/evidence/${second.id}`);
    expect(removed.status).toBe(200);
    expect(removed.json.evidence.map((row: any) => row.id)).toEqual([first.id]);
    expect(removed.json.memory).toMatchObject({ evidence_count: 1, first_seen_on: "2026-09-01", last_seen_on: "2026-09-01" });

    const last = await api.delete(`/api/memories/${id}/evidence/${first.id}`);
    expect([last.status, last.json.error, last.json.message]).toEqual([409, "last_evidence", "A core memory needs at least one passage. Add another before removing this one, or archive the memory."]);
    expect(await rows("evidence")).toBe(1);

    // Someone else's passage is not this one's to remove.
    const other = await api.post("/api/memories", { moment_id: two.moment.id, statement: "Portuguese is going well", kind: "project" });
    expect((await api.delete(`/api/memories/${id}/evidence/${other.json.evidence[0].id}`)).status).toBe(404);
  });

  test("a note on a passage can be added, changed and cleared", async () => {
    const at = await passage("Called Mum. We talked for two hours.");
    const made = await api.post("/api/memories", { moment_id: at.moment.id, statement: "Mum and I are close", kind: "relationship" });
    const [evidence] = made.json.evidence;

    const noted = await api.patch(`/api/memories/${made.json.memory.id}/evidence/${evidence.id}`, { note: " Two hours! " });
    expect(noted.json.evidence[0].note).toBe("Two hours!");
    const cleared = await api.patch(`/api/memories/${made.json.memory.id}/evidence/${evidence.id}`, { note: "" });
    expect(cleared.json.evidence[0].note).toBeNull();
  });

  test("the list is most recently supported first, filters by kind, and keeps archived ones apart", async () => {
    const old = await passage("I'm someone who finishes things.", "2026-01-05");
    const recent = await passage("Want to run a marathon next year.", "2026-11-25");
    const middle = await passage("I hate meetings that could be emails.", "2026-06-15");
    await api.post("/api/memories", { moment_id: old.moment.id, statement: "I finish things", kind: "identity" });
    await api.post("/api/memories", { moment_id: recent.moment.id, statement: "Run a marathon", kind: "goal" });
    const opinion = await api.post("/api/memories", { moment_id: middle.moment.id, statement: "Most meetings should be emails", kind: "opinion" });
    // Supported again today: it moves to the top.
    const today = await passage("Another pointless meeting.", "2026-11-28");
    await api.post(`/api/memories/${opinion.json.memory.id}/evidence`, { moment_id: today.moment.id });

    const listed = await api.get("/api/memories");
    expect(listed.status).toBe(200);
    expect(listed.json.memories.map((row: any) => row.statement)).toEqual(["Most meetings should be emails", "Run a marathon", "I finish things"]);
    expect(listed.json.memories[0]).toMatchObject({ evidence_count: 2, last_seen_on: "2026-11-28", level_name: "Active" });
    expect(listed.json.archived_count).toBe(0);

    expect((await api.get("/api/memories?kind=goal")).json.memories.map((row: any) => row.statement)).toEqual(["Run a marathon"]);
    const refused = await api.get("/api/memories?kind=mood");
    expect([refused.status, refused.json.message]).toEqual([422, "Choose one of the kinds."]);
    expect((await api.get("/api/memories/999999")).status).toBe(404);
    expect((await api.get("/api/memories/abc")).status).toBe(404);
  });

  test("a single entry marks the moments that back a core memory", async () => {
    const at = await passage("I want to learn the cello.");
    const quiet = await passage("Nothing much today.");
    const made = await api.post("/api/memories", { moment_id: at.moment.id, statement: "Learn the cello", kind: "goal" });

    const entry = await api.entry(at.entry.id);
    expect(entry.inputs[0]!.moments![0]!.memories).toEqual([{ id: made.json.memory.id, statement: "Learn the cello", archived: false }]);
    expect((await api.entry(quiet.entry.id)).inputs[0]!.moments![0]!.memories).toEqual([]);

    await api.patch(`/api/memories/${made.json.memory.id}`, { archived: true });
    expect((await api.entry(at.entry.id)).inputs[0]!.moments![0]!.memories).toEqual([{ id: made.json.memory.id, statement: "Learn the cello", archived: true }]);

    // Lists stay as they were: no per-moment detail.
    const list = await api.get("/api/entries");
    expect(list.json.entries[0].inputs[0].moments).toBeUndefined();
  });

  test("an evidence row whose moment was replaced still shows, marked as from an earlier reading", async () => {
    const at = await passage("I keep putting off the tax return.");
    const made = await api.post("/api/memories", { moment_id: at.moment.id, statement: "I put off paperwork", kind: "blocker" });
    await db().updateTable("moments").set({ active: false, superseded_at: new Date() }).where("id", "=", at.moment.id).execute();

    const read = await api.get(`/api/memories/${made.json.memory.id}`);
    expect(read.json.evidence).toEqual([expect.objectContaining({ quote: "I keep putting off the tax return.", current: false })]);
  });

  test("the status counts them, and the export carries every row", async () => {
    const at = await passage("I want to write a book.", "2026-11-01");
    const made = await api.post("/api/memories", { moment_id: at.moment.id, statement: "Write a book", kind: "goal" });
    await api.patch(`/api/memories/${made.json.memory.id}`, { level: 4 });
    const other = await api.post("/api/memories", { moment_id: at.moment.id, statement: "I like writing", kind: "interest" });
    await api.patch(`/api/memories/${other.json.memory.id}`, { archived: true });

    expect((await api.get("/api/status")).json.counts.core_memories).toBe(1);

    const journal = journalFromExport((await api.get("/api/export")).raw);
    expect(journal.core_memories.map((row: any) => [row.statement, row.kind, row.level, row.life_cycle, row.rule_version])).toEqual([
      ["Write a book", "goal", 4, "active", "manual"],
      ["I like writing", "interest", 0, "archived", "manual"],
    ]);
    expect(journal.evidence.map((row: any) => [row.core_memory_id, row.moment_id, row.quote])).toEqual([
      [made.json.memory.id, at.moment.id, "I want to write a book."],
      [other.json.memory.id, at.moment.id, "I want to write a book."],
    ]);
    expect(journal.level_changes.map((row: any) => [row.core_memory_id, row.old_level, row.new_level, row.reason])).toEqual([
      [made.json.memory.id, null, 3, "Marked by you"],
      [made.json.memory.id, 3, 4, "Set by you"],
      [other.json.memory.id, null, 3, "Marked by you"],
      [other.json.memory.id, 3, 0, "Archived by you"],
    ]);
  });
});

describe("goals accepted from the inbox", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("become core memories like any other: Active, marked by you, standing on their passage", async () => {
    const at = await passage("I really want to learn to sail properly.", "2026-11-20");
    const goal = await suggestion("goal", "Learn to sail", { at, proposal: { first_step: "Find a course" } });
    const accepted = await api.post(`/api/suggestions/${goal.id}/accept`);
    const id = accepted.json.suggestion.result.core_memory_id;

    const listed = await api.get("/api/memories");
    expect(listed.json.memories).toEqual([
      expect.objectContaining({ id, statement: "Learn to sail", kind: "goal", level: 3, level_name: "Active", level_reason: "Marked by you", evidence_count: 1, origin: { by: "goal", suggestion_id: goal.id } }),
    ]);
    const page = await api.get(`/api/memories/${id}`);
    expect(page.json.evidence).toEqual([expect.objectContaining({ moment_id: at.moment.id, quote: "I really want to learn to sail properly.", occurred_on: "2026-11-20" })]);
    expect(page.json.level_changes.map((row: any) => [row.old_level, row.new_level, row.reason, row.rule_version])).toEqual([[null, 3, "Marked by you", "manual"]]);
  });

  test("reopening still archives it, and accepting again brings the same one back", async () => {
    const at = await passage("I want to read more poetry.", "2026-11-21");
    const goal = await suggestion("goal", "Read more poetry", { at });
    const id = (await api.post(`/api/suggestions/${goal.id}/accept`)).json.suggestion.result.core_memory_id;
    await api.patch(`/api/memories/${id}`, { level: 4 });

    await api.post(`/api/suggestions/${goal.id}/reopen`);
    const archived = (await api.get(`/api/memories/${id}`)).json.memory;
    expect(archived).toMatchObject({ life_cycle: "archived", level: 0, origin: { by: "goal", suggestion_id: goal.id } });

    const again = await api.post(`/api/suggestions/${goal.id}/accept`, { changes: { title: "Read poetry every week" } });
    expect(again.json.suggestion.result.core_memory_id).toBe(id);
    const back = await api.get(`/api/memories/${id}`);
    // Reviving leaves the statement as it was; the edited title does not overwrite it.
    expect(back.json.memory).toMatchObject({ statement: "Read more poetry", life_cycle: "active", level: 4 });
    expect(back.json.evidence).toHaveLength(1);
    expect(back.json.level_changes.map((row: any) => [row.old_level, row.new_level])).toEqual([
      [null, 3],
      [3, 4],
      [4, 0],
      [0, 4],
    ]);
    expect(await rows("core_memories")).toBe(1);
  });

  test("a goal with no passage behind it is still kept, with no evidence to show", async () => {
    const goal = await suggestion("goal", "Be kinder to myself");
    const id = (await api.post(`/api/suggestions/${goal.id}/accept`)).json.suggestion.result.core_memory_id;
    expect((await api.get(`/api/memories/${id}`)).json).toMatchObject({ memory: { evidence_count: 0, first_seen_on: null }, evidence: [] });
  });
});

describe("who may use the core memory routes", () => {
  let owner: Owner;

  beforeEach(async () => {
    await resetPhase2();
    owner = await createOwner();
  });

  const changes = (momentId: number): ["POST" | "PATCH" | "DELETE", string, unknown][] => [
    ["POST", "/api/memories", { moment_id: momentId, statement: "x", kind: "goal" }],
    ["POST", "/api/memories/1/evidence", { moment_id: momentId }],
    ["PATCH", "/api/memories/1", { level: 4 }],
    ["PATCH", "/api/memories/1/evidence/1", { note: "x" }],
    ["DELETE", "/api/memories/1/evidence/1", undefined],
  ];

  test("nothing answers without signing in", async () => {
    const at = await passage("Private words.");
    const stranger = await client();
    for (const read of ["/api/memories", "/api/memories/1"]) expect((await stranger.get(read)).status).toBe(401);
    for (const [method, url, body] of changes(at.moment.id)) {
      const response = await stranger.request(method, url, { body });
      expect([method, url, response.status, response.json.error]).toEqual([method, url, 401, "signed_out"]);
    }
    expect(await rows("core_memories")).toBe(0);
  });

  test("a cookie session needs the CSRF token on every change", async () => {
    const at = await passage("I like long walks.");
    const browser = await client();
    await browser.signIn(owner);
    for (const [method, url, body] of changes(at.moment.id)) {
      const response = await browser.request(method, url, { body, csrf: false });
      expect([method, url, response.status, response.json.error]).toEqual([method, url, 403, "csrf"]);
    }
    expect(await rows("core_memories")).toBe(0);
    expect((await browser.post("/api/memories", { moment_id: at.moment.id, statement: "I like long walks", kind: "interest" })).status).toBe(201);
  });

  test("the phone's bearer session needs no CSRF token", async () => {
    const at = await passage("I like long walks.");
    // A code is good for one sign-in, so the phone signs in first here.
    const phone = await client();
    const signedIn = await phone.app.inject({ method: "POST", url: "/api/session", payload: { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret), session: "token" } });
    phone.bearer = signedIn.json().token;
    const made = await phone.post("/api/memories", { moment_id: at.moment.id, statement: "I like long walks", kind: "interest" });
    expect(made.status).toBe(201);
    expect((await phone.patch(`/api/memories/${made.json.memory.id}`, { level: 2 })).status).toBe(200);
    expect((await phone.get("/api/memories")).json.memories).toHaveLength(1);
  });

  test("statements, quotes and notes never reach the log", async () => {
    const lines: string[] = [];
    const app = await buildApp({ logStream: new Writable({ write: (chunk, _encoding, done) => (lines.push(chunk.toString()), done()) }) });
    try {
      const api = new Client(app);
      await api.signIn(owner);
      const at = await passage("A secret about marmalade and Ozymandias.");
      const later = await passage("More marmalade thoughts.");
      const made = await api.post("/api/memories", { moment_id: at.moment.id, statement: "Marmalade matters", kind: "opinion", quote: "A secret about marmalade", note: "Ozymandias knows" });
      const id = made.json.memory.id;
      await api.post("/api/memories", { moment_id: at.moment.id, statement: "Marmalade", kind: "opinion", quote: "not in it, quince" }); // refused
      await api.post(`/api/memories/${id}/evidence`, { moment_id: later.moment.id, note: "marmalade again" });
      await api.patch(`/api/memories/${id}`, { statement: "Marmalade really matters", level: 4 });
      await api.patch(`/api/memories/${id}/evidence/${made.json.evidence[0].id}`, { note: "Ozymandias said so" });
      await api.get("/api/memories?kind=opinion");
      await api.get(`/api/memories/${id}`);

      const log = lines.join("");
      expect(log).toMatch('"route":"/api/memories/:id/evidence"');
      for (const word of ["marmalade", "Marmalade", "Ozymandias", "quince", "secret"]) expect(log).not.toContain(word);
    } finally {
      await app.close();
    }
  });
});
