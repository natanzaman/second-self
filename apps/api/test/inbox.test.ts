import { beforeEach, describe, expect, test } from "vitest";
import { db } from "../src/db";
import { Client, client, createOwner } from "./support/helpers";
import { entity, mention, passage, reloadEntity, reloadEvent, reloadReminder, reloadSuggestion, reloadTask, resetPhase2, rows, suggestion } from "./support/phase2";

const FUTURE = "2031-03-04T09:00:00+02:00";

describe("the inbox", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("lists what is waiting, newest first, each with the words that triggered it and where they came from", async () => {
    const morning = await passage("I should email the landlord about the heating. It keeps cutting out.", "2026-11-26");
    const first = await suggestion("task", "Email the landlord about the heating", { at: morning, quote: "I should email the landlord about the heating." });
    const second = await suggestion("reminder", "Call Dana", { at: morning, proposal: { remind_at: FUTURE } });
    await suggestion("task", "Already handled", { at: morning, status: "dismissed" });

    const listed = await api.get("/api/suggestions");
    expect(listed.status).toBe(200);
    expect(listed.json.suggestions.map((row: any) => row.id)).toEqual([second.id, first.id]);
    expect(listed.json.pending_count).toBe(2);
    expect(listed.json.next_cursor).toBeNull();

    const shown = listed.json.suggestions[1];
    expect(shown).toMatchObject({
      kind: "task",
      status: "pending",
      title: "Email the landlord about the heating",
      quote: "I should email the landlord about the heating.",
      proposal: { title: "Email the landlord about the heating" },
      moment_id: morning.moment.id,
      entry_id: morning.entry.id,
      entry_kind: "text",
      occurred_on: "2026-11-26",
      entity: null,
      rule_version: "propose@1",
      edited: false,
      decision: null,
      result: null,
      decided_at: null,
    });
    expect(listed.json.suggestions[0].proposal.remind_at).toBe(FUTURE);

    expect((await api.get("/api/suggestions?status=dismissed")).json.suggestions.map((row: any) => row.title)).toEqual(["Already handled"]);
    expect((await api.get("/api/suggestions?status=all")).json.suggestions).toHaveLength(3);
    const refused = await api.get("/api/suggestions?status=nonsense");
    expect([refused.status, refused.json.message]).toEqual([422, "That status is not one of the choices."]);
  });

  test("pages with a cursor", async () => {
    const at = await passage("A long list of intentions.");
    const made = [];
    for (let index = 0; index < 5; index += 1) made.push(await suggestion("task", `Thing ${index}`, { at }));

    const firstPage = await api.get("/api/suggestions?limit=2");
    expect(firstPage.json.suggestions.map((row: any) => row.title)).toEqual(["Thing 4", "Thing 3"]);
    const secondPage = await api.get(`/api/suggestions?limit=2&cursor=${firstPage.json.next_cursor}`);
    expect(secondPage.json.suggestions.map((row: any) => row.title)).toEqual(["Thing 2", "Thing 1"]);
    const lastPage = await api.get(`/api/suggestions?limit=2&cursor=${secondPage.json.next_cursor}`);
    expect(lastPage.json.suggestions.map((row: any) => row.title)).toEqual(["Thing 0"]);
    expect(lastPage.json.next_cursor).toBeNull();
    expect((await api.get("/api/suggestions?cursor=abc")).status).toBe(422);
  });

  test("an archived entry's suggestions leave the inbox with it and come back with it", async () => {
    const at = await passage("I need to renew my passport.");
    await suggestion("task", "Renew my passport", { at });
    await api.post(`/api/entries/${at.entry.id}/archive`);

    expect((await api.get("/api/suggestions")).json).toMatchObject({ suggestions: [], pending_count: 0 });
    await api.post(`/api/entries/${at.entry.id}/unarchive`);
    expect((await api.get("/api/suggestions")).json.pending_count).toBe(1);
  });

  test("accepting a task makes the task, pointing back at the suggestion and its words", async () => {
    const at = await passage("I should email the landlord about the heating by Friday.");
    const row = await suggestion("task", "Email the landlord", { at, proposal: { due_on: "2026-12-04", notes: "About the heating" } });

    const accepted = await api.post(`/api/suggestions/${row.id}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.json.suggestion).toMatchObject({ status: "accepted", edited: false, decision: null, result: { task_id: accepted.json.task.id } });
    expect(accepted.json.suggestion.decided_at).not.toBeNull();
    expect(accepted.json.task).toMatchObject({
      title: "Email the landlord",
      notes: "About the heating",
      due_on: "2026-12-04",
      status: "open",
      done_at: null,
      done_source: null,
      done_moment: null,
      suggestion_id: row.id,
      quote: "I should email the landlord about the heating by Friday.",
    });

    // The decision is kept on the suggestion, beside the rules that produced it.
    const stored = await reloadSuggestion(row.id);
    expect([stored.status, stored.rule_version, stored.edited, stored.decided_at instanceof Date]).toEqual(["accepted", "propose@1", false, true]);
    expect((await api.get("/api/suggestions")).json.pending_count).toBe(0);
    expect((await api.get("/api/tasks")).json.tasks.map((task: any) => task.title)).toEqual(["Email the landlord"]);
  });

  test("accepting with changes is an edit: the changes are kept, and only what really changed", async () => {
    const at = await passage("I should email the landlord.");
    const row = await suggestion("task", "Email the landlord", { at, proposal: { due_on: "2026-12-04" } });

    const accepted = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { title: "Call the landlord", due_on: "2026-12-04", notes: "He answers the phone" } });
    expect(accepted.json.suggestion).toMatchObject({ status: "accepted", edited: true, decision: { title: "Call the landlord", notes: "He answers the phone" }, title: "Email the landlord" });
    expect(accepted.json.task).toMatchObject({ title: "Call the landlord", due_on: "2026-12-04", notes: "He answers the phone" });

    // Sending the proposal back unchanged is not an edit.
    const same = await suggestion("task", "Water the plants", { at, proposal: { due_on: null } });
    const plain = await api.post(`/api/suggestions/${same.id}/accept`, { changes: { title: "Water the plants", due_on: null } });
    expect(plain.json.suggestion).toMatchObject({ edited: false, decision: null });
  });

  test("a reminder needs a time that has not passed before it can be accepted", async () => {
    const at = await passage("Remind me to call Dana.");
    const row = await suggestion("reminder", "Call Dana", { at });

    const noTime = await api.post(`/api/suggestions/${row.id}/accept`);
    expect([noTime.status, noTime.json.error, noTime.json.message]).toEqual([422, "invalid", "Give the reminder a date and time before accepting it."]);
    const past = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { remind_at: "2020-01-01T09:00:00Z" } });
    expect([past.status, past.json.message]).toEqual([422, "That time has already passed. Pick a later one."]);
    const malformed = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { remind_at: "tomorrow morning" } });
    expect([malformed.status, malformed.json.message]).toEqual([422, "Give the reminder a date and time."]);
    expect((await reloadSuggestion(row.id)).status).toBe("pending");
    expect(await rows("reminders")).toBe(0);

    const accepted = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { remind_at: FUTURE } });
    expect(accepted.status).toBe(200);
    expect(accepted.json.reminder).toMatchObject({ title: "Call Dana", status: "scheduled", sent_count: 0, suggestion_id: row.id, quote: "Remind me to call Dana." });
    expect(new Date(accepted.json.reminder.remind_at).toISOString()).toBe(new Date(FUTURE).toISOString());
    expect(accepted.json.suggestion).toMatchObject({ edited: true, decision: { remind_at: FUTURE }, result: { reminder_id: accepted.json.reminder.id } });
  });

  test("a schedule block becomes a schedule item on its day", async () => {
    const at = await passage("Tomorrow morning I'll go for a run, then work on the app from two to four.");
    const run = await suggestion("schedule_block", "Go for a run", { at, proposal: { date: "2026-11-28", part_of_day: "morning" } });
    const work = await suggestion("schedule_block", "Work on the app", { at, proposal: { date: "2026-11-28", start_time: "14:00", end_time: "16:00" } });
    const undated = await suggestion("schedule_block", "Sometime", { at });

    const accepted = await api.post(`/api/suggestions/${run.id}/accept`);
    expect(accepted.json.event).toMatchObject({ title: "Go for a run", date: "2026-11-28", start_time: null, end_time: null, part_of_day: "morning", status: "planned", suggestion_id: run.id });
    const timed = await api.post(`/api/suggestions/${work.id}/accept`);
    expect(timed.json.event).toMatchObject({ start_time: "14:00", end_time: "16:00", part_of_day: null });
    expect(timed.json.suggestion.result).toEqual({ event_id: timed.json.event.id });

    const refused = await api.post(`/api/suggestions/${undated.id}/accept`);
    expect([refused.status, refused.json.message]).toEqual([422, "Pick a day for it before accepting it."]);
    const backwards = await api.post(`/api/suggestions/${undated.id}/accept`, { changes: { date: "2026-11-28", start_time: "16:00", end_time: "14:00" } });
    expect([backwards.status, backwards.json.message]).toEqual([422, "The end time is not after the start time."]);
    const garbled = await api.post(`/api/suggestions/${undated.id}/accept`, { changes: { date: "28/11/2026" } });
    expect([garbled.status, garbled.json.message]).toEqual([422, "Write the day like 2026-11-30."]);
  });

  test("a goal becomes a core memory standing on the passage it came from, with its first step as a task", async () => {
    const at = await passage("I really want to learn to sail properly.", "2026-11-20");
    const row = await suggestion("goal", "Learn to sail", { at, proposal: { first_step: "Find a beginners' course" } });

    const accepted = await api.post(`/api/suggestions/${row.id}/accept`);
    expect(accepted.status).toBe(200);
    const memory = await db().selectFrom("core_memories").selectAll().executeTakeFirstOrThrow();
    // Like a core memory you mark yourself: Active, with the reason and the change recorded.
    expect(memory).toMatchObject({ statement: "Learn to sail", kind: "goal", life_cycle: "active", verdict: "confirmed", level: 3, level_reason: "Marked by you", rule_version: "manual", first_seen_on: "2026-11-20", last_seen_on: "2026-11-20" });
    const evidence = await db().selectFrom("evidence").selectAll().executeTakeFirstOrThrow();
    expect(evidence).toMatchObject({ core_memory_id: memory.id, moment_id: at.moment.id, stance: "supports", quote: "I really want to learn to sail properly." });

    expect(accepted.json.task).toMatchObject({ title: "Find a beginners' course", status: "open", suggestion_id: row.id });
    expect((await reloadTask(accepted.json.task.id)).core_memory_id).toBe(memory.id);
    expect(accepted.json.suggestion.result).toEqual({ task_id: accepted.json.task.id, core_memory_id: memory.id, track_id: accepted.json.track.id });

    // Undone: the goal is archived and its first step dropped. Neither is deleted.
    const reopened = await api.post(`/api/suggestions/${row.id}/reopen`);
    expect(reopened.json.suggestion).toMatchObject({ status: "pending", result: null });
    expect((await db().selectFrom("core_memories").selectAll().executeTakeFirstOrThrow()).life_cycle).toBe("archived");
    expect((await reloadTask(accepted.json.task.id)).status).toBe("dropped");

    // A goal with no first step is still a goal.
    const bare = await suggestion("goal", "Read more poetry", { at });
    const plain = await api.post(`/api/suggestions/${bare.id}/accept`);
    expect(plain.json.task).toBeUndefined();
    expect(plain.json.suggestion.result.core_memory_id).toBeGreaterThan(memory.id);
  });

  test("a whole plan is accepted in one tap, all of it or none of it", async () => {
    const at = await passage("Today: gym at seven, write until lunch, call the bank in the afternoon.", "2026-11-28");
    const gym = await suggestion("schedule_block", "Gym", { at, proposal: { date: "2026-11-28", start_time: "07:00" } });
    const write = await suggestion("schedule_block", "Write", { at, proposal: { date: "2026-11-28", part_of_day: "morning" } });
    const bank = await suggestion("schedule_block", "Call the bank", { at, proposal: { date: "2026-11-28", part_of_day: "afternoon" } });

    const accepted = await api.post("/api/suggestions/accept", { ids: [gym.id, write.id, bank.id, gym.id] });
    expect(accepted.status).toBe(200);
    expect(accepted.json.decisions.map((decision: any) => [decision.suggestion.status, decision.event.title])).toEqual([
      ["accepted", "Gym"],
      ["accepted", "Write"],
      ["accepted", "Call the bank"],
    ]);
    expect(await rows("events")).toBe(3);

    // One of them is already decided: nothing in the tap goes through.
    const later = await suggestion("schedule_block", "Stretch", { at, proposal: { date: "2026-11-28", part_of_day: "evening" } });
    const refused = await api.post("/api/suggestions/accept", { ids: [later.id, gym.id] });
    expect([refused.status, refused.json.error, refused.json.message]).toEqual([409, "already_decided", "This one has already been accepted. Nothing was accepted."]);
    expect((await reloadSuggestion(later.id)).status).toBe("pending");
    expect(await rows("events")).toBe(3);

    const empty = await api.post("/api/suggestions/accept", { ids: [] });
    expect([empty.status, empty.json.message]).toEqual([422, "Choose at least one suggestion."]);
    expect((await api.post("/api/suggestions/accept", { ids: [later.id, 99999] })).status).toBe(404);
    expect((await reloadSuggestion(later.id)).status).toBe("pending");
  });

  test("dismissing is kept too, and a decided suggestion cannot be decided again", async () => {
    const at = await passage("I should probably learn Portuguese.");
    const row = await suggestion("task", "Learn Portuguese", { at, ruleVersion: "propose@3" });

    const dismissed = await api.post(`/api/suggestions/${row.id}/dismiss`);
    expect(dismissed.json.suggestion).toMatchObject({ status: "dismissed", rule_version: "propose@3", result: null });
    expect(dismissed.json.suggestion.decided_at).not.toBeNull();
    expect(await rows("tasks")).toBe(0);

    for (const action of ["accept", "dismiss"]) {
      const again = await api.post(`/api/suggestions/${row.id}/${action}`);
      expect([again.status, again.json.error, again.json.message]).toEqual([409, "already_decided", "This one has already been dismissed."]);
    }

    // The pipeline withdraws a suggestion when the passage behind it is read again.
    const stale = await suggestion("task", "From an old reading", { at, status: "withdrawn" });
    for (const action of ["accept", "dismiss", "reopen"]) {
      const response = await api.post(`/api/suggestions/${stale.id}/${action}`);
      expect([response.status, response.json.error]).toEqual([409, "already_decided"]);
      expect(response.json.message).toMatch("no longer stands");
    }
  });

  test("reopening undoes a decision without deleting what it made, and it can be decided afresh", async () => {
    const at = await passage("I need to book the dentist. Remind me Monday. I'll do it Tuesday morning.");
    const task = await suggestion("task", "Book the dentist", { at });
    const reminder = await suggestion("reminder", "Book the dentist", { at, proposal: { remind_at: FUTURE } });
    const block = await suggestion("schedule_block", "Book the dentist", { at, proposal: { date: "2026-12-01", part_of_day: "morning" } });

    const madeTask = (await api.post(`/api/suggestions/${task.id}/accept`)).json.task;
    const madeReminder = (await api.post(`/api/suggestions/${reminder.id}/accept`)).json.reminder;
    const madeEvent = (await api.post(`/api/suggestions/${block.id}/accept`)).json.event;

    for (const id of [task.id, reminder.id, block.id]) {
      const reopened = await api.post(`/api/suggestions/${id}/reopen`);
      expect(reopened.status).toBe(200);
      expect(reopened.json.suggestion).toMatchObject({ status: "pending", edited: false, decision: null, result: null, decided_at: null });
    }
    expect((await reloadTask(madeTask.id)).status).toBe("dropped");
    expect((await reloadReminder(madeReminder.id)).status).toBe("cancelled");
    expect((await reloadEvent(madeEvent.id)).status).toBe("skipped");
    expect((await api.get("/api/suggestions")).json.pending_count).toBe(3);

    // Accepted again: a new task, and the suggestion points at the new one.
    const again = await api.post(`/api/suggestions/${task.id}/accept`, { changes: { title: "Book the dentist and the hygienist" } });
    expect(again.json.task.id).toBeGreaterThan(madeTask.id);
    expect(again.json.suggestion.result).toEqual({ task_id: again.json.task.id });
    expect(await rows("tasks")).toBe(2);

    // A task you already finished is left as it is.
    await api.patch(`/api/tasks/${again.json.task.id}`, { status: "done" });
    await api.post(`/api/suggestions/${task.id}/reopen`);
    expect((await reloadTask(again.json.task.id)).status).toBe("done");

    // A dismissal can be taken back as well, and reopening something still pending changes nothing.
    await api.post(`/api/suggestions/${reminder.id}/dismiss`);
    expect((await api.post(`/api/suggestions/${reminder.id}/reopen`)).json.suggestion.status).toBe("pending");
    expect((await api.post(`/api/suggestions/${reminder.id}/reopen`)).json.suggestion.status).toBe("pending");
  });

  test("a question about who someone is: the same person merges, a different one stays apart", async () => {
    const first = await passage("Had lunch with Dana Levi.", "2026-11-10");
    const second = await passage("Dana called about the weekend.", "2026-11-20");
    const known = await entity("person", "Dana Levi", { relation: "sister" });
    await mention(known, first);
    const provisional = await entity("person", "Dana");
    await mention(provisional, second);
    const options = [
      { value: `merge:${known.id}`, label: "Yes, the same person as Dana Levi" },
      { value: "separate", label: "No, someone else" },
    ];
    const question = await suggestion("question", "Is Dana the same person as Dana Levi?", { at: second, entity: provisional, proposal: { options } });

    const listed = (await api.get("/api/suggestions")).json.suggestions[0];
    expect(listed).toMatchObject({ kind: "question", entity: { id: provisional.id, kind: "person", name: "Dana" } });
    expect(listed.proposal.options).toEqual(options);

    // A question is answered, not accepted, and only with one of its choices.
    const accepted = await api.post(`/api/suggestions/${question.id}/accept`);
    expect([accepted.status, accepted.json.message]).toEqual([422, "This one is a question. Answer it instead."]);
    const offList = await api.post(`/api/suggestions/${question.id}/answer`, { value: "merge:999" });
    expect([offList.status, offList.json.message]).toEqual([422, "That is not one of the choices."]);
    expect((await api.post(`/api/suggestions/${question.id}/answer`, {})).json.message).toBe("Choose one of the answers.");

    const answered = await api.post(`/api/suggestions/${question.id}/answer`, { value: `merge:${known.id}` });
    expect(answered.status).toBe(200);
    expect(answered.json.suggestion).toMatchObject({ status: "accepted", decision: { value: `merge:${known.id}` }, entity: { id: known.id, name: "Dana Levi" } });
    expect((await reloadEntity(provisional.id)).merged_into_id).toBe(known.id);
    const sheet = (await api.get(`/api/entities/${known.id}`)).json;
    expect(sheet.entity).toMatchObject({ name: "Dana Levi", aliases: ["Dana"], mention_count: 2, entry_count: 2, first_seen_on: "2026-11-10", last_seen_on: "2026-11-20" });

    // An answer cannot be undone by reopening.
    const reopened = await api.post(`/api/suggestions/${question.id}/reopen`);
    expect([reopened.status, reopened.json.error]).toEqual([409, "not_reversible"]);

    // "Someone else": the provisional entity stands as its own person, by your say-so.
    const other = await entity("person", "Dan");
    await mention(other, await passage("Dan fixed the boiler."));
    const apart = await suggestion("question", "Is Dan the same person as Dana Levi?", { entity: other, proposal: { options } });
    const kept = await api.post(`/api/suggestions/${apart.id}/answer`, { value: "separate" });
    expect(kept.json.suggestion).toMatchObject({ status: "accepted", decision: { value: "separate" } });
    const standing = await reloadEntity(other.id);
    expect([standing.merged_into_id, standing.user_edited_at instanceof Date]).toEqual([null, true]);

    // Only questions and check-ins can be answered.
    const task = await suggestion("task", "Not a question");
    const wrongKind = await api.post(`/api/suggestions/${task.id}/answer`, { value: "separate" });
    expect([wrongKind.status, wrongKind.json.message]).toEqual([422, "Only a question can be answered. Accept or dismiss this one."]);
  });

  test("merging two people by hand withdraws the question that was asking about them", async () => {
    const known = await entity("person", "Aviv Cohen");
    const provisional = await entity("person", "Aviv");
    await mention(known, await passage("Coffee with Aviv Cohen."));
    await mention(provisional, await passage("Aviv seemed tired."));
    const question = await suggestion("question", "Is Aviv the same person as Aviv Cohen?", {
      entity: provisional,
      proposal: { options: [{ value: `merge:${known.id}`, label: "Same" }, { value: "separate", label: "Different" }] },
    });

    expect((await api.post(`/api/entities/${provisional.id}/merge`, { into_id: known.id })).status).toBe(200);
    expect((await reloadSuggestion(question.id)).status).toBe("withdrawn");
    expect((await api.get("/api/suggestions")).json.pending_count).toBe(0);
  });

  test("a suggestion that does not exist is a 404, whatever is done to it", async () => {
    for (const path of ["/api/suggestions/999/accept", "/api/suggestions/999/dismiss", "/api/suggestions/999/reopen", "/api/suggestions/abc/accept", "/api/suggestions/1e3/dismiss"]) {
      const response = await api.post(path);
      expect([path, response.status, response.json.error]).toEqual([path, 404, "not_found"]);
    }
    expect((await api.post("/api/suggestions/999/answer", { value: "separate" })).status).toBe(404);
  });
});
