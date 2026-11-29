import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import pg from "pg";
import { beforeEach, describe, expect, test } from "vitest";
import { currentOtp } from "../src/auth/users";
import { db } from "../src/db";
import { buildApp } from "../src/http/app";
import { Client, PASSWORD, client, createOwner, type Owner } from "./support/helpers";
import { entity, item, link, mention, passage, resetPhase2, suggestion } from "./support/phase2";

const FUTURE = "2031-03-04T09:00:00+02:00";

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

describe("what extraction found, as the app sees it", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("a single entry's moments carry who and what is mentioned and what else they hold", async () => {
    const at = await passage("Went sailing with Dana. I should book lessons.", "2026-11-22");
    const dana = await entity("person", "Dana Levi");
    const sailing = await entity("interest", "Sailing");
    await mention(sailing, at, "sailing");
    await mention(dana, at, "Dana");
    const stale = await mention(dana, at, "Dana");
    await db().updateTable("mentions").set({ active: false }).where("id", "=", stale.id).execute();
    await item("event", at, "Went sailing with Dana", "Went sailing with Dana.");
    await item("intention", at, "Book sailing lessons", "I should book lessons.");
    await suggestion("task", "Book sailing lessons", { at });
    await suggestion("task", "Dismissed already", { at, status: "dismissed" });

    const entry = await api.entry(at.entry.id);
    expect(entry.pending_suggestions).toBe(1);
    const moment = entry.inputs[0]!.moments![0]!;
    // In the order they appear in the text.
    expect(moment.mentions).toEqual([
      { id: expect.any(Number), entity: { id: sailing.id, kind: "interest", name: "Sailing" }, surface: "sailing", quote: at.moment.text, moment_id: at.moment.id, entry_id: at.entry.id, input_id: at.moment.asset_id, occurred_on: "2026-11-22", start_char: 5, end_char: 12 },
      { id: expect.any(Number), entity: { id: dana.id, kind: "person", name: "Dana Levi" }, surface: "Dana", quote: at.moment.text, moment_id: at.moment.id, entry_id: at.entry.id, input_id: at.moment.asset_id, occurred_on: "2026-11-22", start_char: 18, end_char: 22 },
    ]);
    expect(moment.items).toEqual([
      { id: expect.any(Number), kind: "event", text: "Went sailing with Dana", quote: "Went sailing with Dana.", moment_id: at.moment.id, entry_id: at.entry.id, occurred_on: "2026-11-22" },
      { id: expect.any(Number), kind: "intention", text: "Book sailing lessons", quote: "I should book lessons.", moment_id: at.moment.id, entry_id: at.entry.id, occurred_on: "2026-11-22" },
    ]);

    // An entry extraction has not reached yet simply has none.
    const bare = await api.entry((await passage("Nothing found here.")).entry.id);
    expect(bare.inputs[0]!.moments![0]).toMatchObject({ mentions: [], items: [] });
    expect(bare.pending_suggestions).toBe(0);
  });

  test("the timeline shows how many suggestions each entry has waiting, in a fixed number of queries", async () => {
    const counted = async (): Promise<number> => {
      const original = pg.Client.prototype.query;
      let queries = 0;
      pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
        queries += 1;
        return (original as (...inner: unknown[]) => unknown).apply(this, args);
      } as typeof original;
      try {
        expect((await api.get("/api/entries")).status).toBe(200);
      } finally {
        pg.Client.prototype.query = original;
      }
      return queries;
    };

    const dana = await entity("person", "Dana");
    const first = await passage("Dana and the plan.", "2026-11-01");
    await mention(dana, first);
    await suggestion("task", "One", { at: first });
    const few = await counted();

    for (let day = 2; day <= 12; day += 1) {
      const at = await passage(`Dana again, day ${day}. Dana, Dana, Dana.`, `2026-11-${String(day).padStart(2, "0")}`);
      for (let index = 0; index < 4; index += 1) await mention(dana, at);
      for (let index = 0; index < 3; index += 1) await suggestion("task", `Task ${day}-${index}`, { at });
      await item("intention", at, "Something");
    }
    const many = await counted();
    expect(many).toBe(few);

    const listed = (await api.get("/api/entries")).json.entries;
    expect(listed).toHaveLength(12);
    expect(listed.map((entry: any) => entry.pending_suggestions)).toEqual([...Array(11).fill(3), 1]);
    // Lists stay light: no mentions travel with the timeline.
    expect(JSON.stringify(listed)).not.toContain("mentions");
  });

  test("status counts the people, the interests, the inbox and the open tasks", async () => {
    const at = await passage("Dana, Aviv, sailing and the old port.");
    for (const [kind, name] of [["person", "Dana"], ["person", "Aviv"], ["interest", "sailing"], ["place", "the old port"]] as const) {
      await mention(await entity(kind, name), at, name);
    }
    await entity("person", "Never mentioned");
    const merged = await entity("person", "Dani");
    await mention(merged, at, "Dana");
    await api.post(`/api/entities/${merged.id}/merge`, { into_id: 1 });
    await suggestion("task", "Pending one", { at });
    await suggestion("task", "Pending two", { at });
    await suggestion("task", "Decided", { at, status: "accepted" });
    await api.post("/api/tasks", { title: "Open" });
    const done = (await api.post("/api/tasks", { title: "Done" })).json.task;
    await api.patch(`/api/tasks/${done.id}`, { status: "done" });

    const status = (await api.get("/api/status")).json;
    expect(status.counts).toMatchObject({ entries: 1, moments: 1, people: 2, interests: 1, inbox: 2, open_tasks: 1 });
  });

  test("the export holds everything phase 2 stores, decisions and merged entities included", async () => {
    const at = await passage("Dana wants me to sail to Greece. I should call her on Tuesday.", "2026-11-18");
    const dana = await entity("person", "Dana Levi", { aliases: ["Dana"], relation: "sister" });
    const greece = await entity("place", "Greece");
    const duplicate = await entity("person", "Dana");
    await mention(dana, at, "Dana");
    await mention(greece, at, "Greece");
    await mention(duplicate, at, "her");
    await link(dana, greece, { strength: 0.7, together: 1, lastSeen: "2026-11-18" });
    await item("intention", at, "Call Dana on Tuesday", "I should call her on Tuesday.");
    await api.post(`/api/entities/${duplicate.id}/merge`, { into_id: dana.id });

    const task = await suggestion("task", "Call Dana", { at, proposal: { due_on: "2026-11-24" } });
    const reminder = await suggestion("reminder", "Call Dana", { at, proposal: { remind_at: FUTURE } });
    const block = await suggestion("schedule_block", "Call Dana", { at, proposal: { date: "2026-11-24", part_of_day: "evening" } });
    const goal = await suggestion("goal", "Sail to Greece", { at, proposal: { first_step: "Ask Dana about dates" } });
    const dismissed = await suggestion("task", "Buy a boat", { at });
    await api.post(`/api/suggestions/${task.id}/accept`, { changes: { title: "Phone Dana" } });
    await api.post(`/api/suggestions/${reminder.id}/accept`);
    await api.post(`/api/suggestions/${block.id}/accept`);
    await api.post(`/api/suggestions/${goal.id}/accept`);
    await api.post(`/api/suggestions/${dismissed.id}/dismiss`);

    const exported = await api.get("/api/export");
    expect(exported.status).toBe(200);
    const journal = journalFromExport(exported.raw);

    expect(journal.entities.map((row: any) => [row.name, row.merged_into_id])).toEqual([
      ["Dana Levi", null],
      ["Greece", null],
      ["Dana", dana.id],
    ]);
    expect(journal.entities[0]).toMatchObject({ kind: "person", aliases: ["Dana"], relation: "sister", mention_count: 2 });
    expect(journal.entities[0]).not.toHaveProperty("embedding");
    expect(journal.mentions.map((row: any) => [row.entity_id, row.surface, row.active])).toEqual([
      [dana.id, "Dana", true],
      [greece.id, "Greece", true],
      [dana.id, "her", true],
    ]);
    expect(journal.mentions[0].quote).toBe(at.moment.text);
    expect(journal.extracted_items).toEqual([expect.objectContaining({ kind: "intention", text: "Call Dana on Tuesday", quote: "I should call her on Tuesday.", moment_id: at.moment.id })]);
    expect(journal.links).toEqual([expect.objectContaining({ a_type: "entity", a_id: dana.id, b_type: "entity", b_id: greece.id, together_count: 1 })]);

    // Every suggestion with what was decided, against the rules that produced it.
    expect(journal.suggestions.map((row: any) => [row.kind, row.status, row.edited, row.rule_version])).toEqual([
      ["task", "accepted", true, "propose@1"],
      ["reminder", "accepted", false, "propose@1"],
      ["schedule_block", "accepted", false, "propose@1"],
      ["goal", "accepted", false, "propose@1"],
      ["task", "dismissed", false, "propose@1"],
    ]);
    expect(journal.suggestions[0]).toMatchObject({ title: "Call Dana", decision: { title: "Phone Dana" }, proposal: { title: "Call Dana", due_on: "2026-11-24" } });
    expect(journal.suggestions.every((row: any) => typeof row.decided_at === "string")).toBe(true);

    expect(journal.tasks.map((row: any) => [row.title, row.suggestion_id])).toEqual([
      ["Phone Dana", task.id],
      ["Ask Dana about dates", goal.id],
    ]);
    expect(journal.reminders).toEqual([expect.objectContaining({ title: "Call Dana", status: "scheduled", suggestion_id: reminder.id })]);
    expect(journal.events).toEqual([expect.objectContaining({ title: "Call Dana", date: "2026-11-24", part_of_day: "evening", suggestion_id: block.id })]);
    expect(journal.core_memories).toEqual([expect.objectContaining({ statement: "Sail to Greece", kind: "goal", verdict: "confirmed" })]);
    expect(journal.evidence).toEqual([expect.objectContaining({ moment_id: at.moment.id, quote: at.moment.text })]);
    expect(journal.level_changes).toEqual([expect.objectContaining({ old_level: null, new_level: 3, reason: "Marked by you", rule_version: "manual" })]);
    // And the entries are still there as before.
    expect(journal.entries.map((entry: any) => entry.id)).toEqual([at.entry.id]);
  });
});

describe("who may use the new routes", () => {
  const READS = [
    "/api/suggestions",
    "/api/tasks",
    "/api/events",
    "/api/reminders",
    "/api/today",
    "/api/push",
    "/api/entities",
    "/api/entities/1",
    "/api/entities/1/mentions",
  ];
  const CHANGES: ["POST" | "PATCH", string, unknown][] = [
    ["POST", "/api/suggestions/accept", { ids: [1] }],
    ["POST", "/api/suggestions/1/accept", {}],
    ["POST", "/api/suggestions/1/dismiss", {}],
    ["POST", "/api/suggestions/1/answer", { value: "separate" }],
    ["POST", "/api/suggestions/1/reopen", {}],
    ["POST", "/api/tasks", { title: "x" }],
    ["PATCH", "/api/tasks/1", { title: "x" }],
    ["POST", "/api/events", { title: "x", date: "2026-12-01" }],
    ["PATCH", "/api/events/1", { title: "x" }],
    ["POST", "/api/reminders", { title: "x", remind_at: FUTURE }],
    ["PATCH", "/api/reminders/1", { title: "x" }],
    ["POST", "/api/reminders/1/acknowledge", {}],
    ["PATCH", "/api/account", { time_zone: "UTC" }],
    ["PATCH", "/api/entities/1", { name: "x" }],
    ["POST", "/api/entities/1/merge", { into_id: 2 }],
  ];
  let owner: Owner;

  beforeEach(async () => {
    await resetPhase2();
    owner = await createOwner();
  });

  test("nothing answers without signing in, and nothing is changed", async () => {
    const stranger = await client();
    await suggestion("task", "Private");
    for (const path of READS) {
      const response = await stranger.get(path);
      expect([path, response.status, response.json.error]).toEqual([path, 401, "signed_out"]);
    }
    for (const [method, path, body] of CHANGES) {
      const response = await stranger.request(method, path, { body });
      expect([method, path, response.status, response.json.error]).toEqual([method, path, 401, "signed_out"]);
    }
    expect((await db().selectFrom("suggestions").select("status").executeTakeFirstOrThrow()).status).toBe("pending");
    expect((await db().selectFrom("tasks").selectAll().execute())).toEqual([]);
  });

  test("with a cookie session every change needs the CSRF token", async () => {
    const browser = await client();
    await browser.signIn(owner);
    for (const [method, path, body] of CHANGES) {
      const response = await browser.request(method, path, { body, csrf: false });
      expect([method, path, response.status, response.json.error]).toEqual([method, path, 403, "csrf"]);
    }
    expect((await db().selectFrom("tasks").selectAll().execute())).toEqual([]);
    expect((await browser.post("/api/tasks", { title: "With the token" })).status).toBe(201);
  });

  test("the iPhone's bearer session needs no CSRF token, and reads the same things", async () => {
    const phone = await client();
    const signedIn = await phone.app.inject({ method: "POST", url: "/api/session", payload: { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret), session: "token" } });
    phone.bearer = signedIn.json().token;
    expect(signedIn.json().user.time_zone).toBe("UTC");

    const zone = await phone.patch("/api/account", { time_zone: "Europe/Lisbon" });
    expect([zone.status, zone.json.state, zone.json.user.time_zone]).toEqual([200, "signed_in", "Europe/Lisbon"]);
    const made = await phone.post("/api/tasks", { title: "From the phone" });
    expect(made.status).toBe(201);
    const row = await suggestion("task", "Accept me from the phone");
    expect((await phone.post(`/api/suggestions/${row.id}/accept`)).status).toBe(200);
    expect((await phone.get("/api/today")).json.tasks.map((task: any) => task.title)).toEqual(["From the phone", "Accept me from the phone"]);
    expect((await phone.get("/api/session")).json.user.time_zone).toBe("Europe/Lisbon");
  });
});

describe("the log, with phase 2 in it", () => {
  beforeEach(resetPhase2);

  test("titles, quotes, names and search words never reach it", async () => {
    const lines: string[] = [];
    const app = await buildApp({ logStream: new Writable({ write: (chunk, _encoding, done) => (lines.push(chunk.toString()), done()) }) });
    try {
      const api = new Client(app);
      await api.signIn(await createOwner());
      const at = await passage("A secret about pomegranates and Zebedee.");
      const person = await entity("person", "Zebedee");
      await mention(person, at);
      const row = await suggestion("task", "Buy pomegranates", { at });

      await api.get("/api/suggestions");
      await api.post(`/api/suggestions/${row.id}/accept`, { changes: { title: "Buy quinces instead" } });
      await api.post("/api/tasks", { title: "Peel the pomegranates" });
      await api.post("/api/tasks", { title: "" }); // refused
      await api.post("/api/events", { title: "Pomegranate market", date: "2026-12-01" });
      await api.post("/api/reminders", { title: "Pomegranates!", remind_at: FUTURE });
      await api.get("/api/entities?q=Zebedee");
      await api.get(`/api/entities/${person.id}`);
      await api.patch(`/api/entities/${person.id}`, { name: "Zebedee Quince", relation: "greengrocer" });
      await api.get("/api/today");
      await api.get("/api/suggestions/9999"); // no such route

      const log = lines.join("");
      expect(lines.length).toBeGreaterThan(10);
      expect(log).toMatch('"route":"/api/suggestions/:id/accept"');
      expect(log).toMatch('"route":"/api/entities"');
      for (const word of ["pomegranate", "Pomegranate", "Zebedee", "quince", "Quince", "greengrocer", "secret"]) expect(log).not.toContain(word);
    } finally {
      await app.close();
    }
  });
});
