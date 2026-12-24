import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../src/db";
import { type Client, client, createOwner } from "./support/helpers";

let api: Client;

beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
});

afterEach(() => {
  vi.useRealTimers();
});

function itIsAt(instant: string): void {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(instant) });
}
/** Noon in UTC on that day, which is also the owner's time zone unless a test changes it. */
const itIs = (day: string) => itIsAt(`${day}T12:00:00Z`);

async function make(body: Record<string, unknown> = {}): Promise<any> {
  const response = await api.post("/api/decisions", { title: "Take the job", ...body });
  expect(response.status).toBe(201);
  return response.json.decision;
}

const list = async (query = "") => (await api.get(`/api/decisions${query}`)).json;
const ids = (decisions: { id: number }[]) => decisions.map((decision) => decision.id);
const refusal = (response: { status: number; json: any }) => [response.status, response.json.error];

describe("making a decision", () => {
  test("a repeated save makes one decision, a race included", async () => {
    const save = (client_uid: string, change = {}) => api.post("/api/decisions", { title: "Take the job", client_uid, ...change });
    const first = await save("one");
    expect(first.status).toBe(201);
    expect(first.json.decision).not.toHaveProperty("client_uid");
    const again = await save("one");
    expect([again.status, again.json]).toEqual([200, first.json]);

    const raced = await Promise.all([1, 2, 3, 4].map(() => save("two")));
    expect(raced.map((response) => response.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(raced.map((response) => response.json.decision.id)).size).toBe(1);
    expect(await db().selectFrom("decisions").select("id").execute()).toHaveLength(2);

    // Without one, each save is its own.
    for (let round = 0; round < 2; round += 1) expect((await api.post("/api/decisions", { title: "Take the job" })).status).toBe(201);
    expect(await db().selectFrom("decisions").select("id").execute()).toHaveLength(4);
  });

  test("a change cannot give one another save's id", async () => {
    const { id } = (await api.post("/api/decisions", { title: "Take the job", client_uid: "mine" })).json.decision;
    expect((await api.patch(`/api/decisions/${id}`, { title: "Changed", client_uid: "theirs" })).status).toBe(200);
    expect(await db().selectFrom("decisions").select(["title", "client_uid"]).execute()).toEqual([{ title: "Changed", client_uid: "mine" }]);
  });

  test("what was written comes back as it was written", async () => {
    itIs("2026-11-20");
    const decision = await make({ title: "  Take the job ", why: "Nearer home.\n\nBetter hours.", expected: "Calmer evenings", confidence: 75, decided_on: "2026-11-18", review_on: "2027-02-20" });
    expect(decision).toEqual({
      id: decision.id,
      title: "Take the job",
      why: "Nearer home.\n\nBetter hours.",
      expected: "Calmer evenings",
      confidence: 75,
      decided_on: "2026-11-18",
      review_on: "2027-02-20",
      outcome: null,
      verdict: null,
      reviewed_on: null,
      archived: false,
      editable: true,
    });
    expect((await list()).waiting).toEqual([decision]);
  });

  test("a title is enough: it was decided today, and blank text is no text", async () => {
    itIs("2026-11-20");
    expect(await make({ why: "  \n" })).toMatchObject({ why: null, expected: null, confidence: null, decided_on: "2026-11-20", review_on: null });
    expect(await make({ confidence: 0 })).toMatchObject({ confidence: 0 });
  });

  test("today is the owner's own", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    itIsAt("2026-11-20T22:30:00Z");
    expect(await make()).toMatchObject({ decided_on: "2026-11-21", editable: true });
    expect((await api.post("/api/decisions", { title: "Later", decided_on: "2026-11-22" })).status).toBe(422);
  });

  test("what cannot be is refused in a sentence that repeats nothing", async () => {
    itIs("2026-11-20");
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ title: "  " }, /what you decided/],
      [{ title: "x".repeat(301) }, /300 characters/],
      [{ title: "Secret", why: "x".repeat(20_001) }, /Why/],
      [{ title: "Secret", expected: 4 }, /expect/],
      [{ title: "Secret", confidence: 101 }, /0 to 100/],
      [{ title: "Secret", confidence: 1.5 }, /0 to 100/],
      [{ title: "Secret", decided_on: "2026-11-21" }, /later than today/],
      [{ title: "Secret", decided_on: "2026-02-31" }, /real day/],
      [{ title: "Secret", review_on: "2026-11-20" }, /after the day you decided/],
      [{ title: "Secret", decided_on: "2026-11-01", review_on: "2026-10-31" }, /after the day you decided/],
      [{ title: "Secret", review_on: "soon" }, /real day/],
    ];
    for (const [body, sentence] of cases) {
      const response = await api.post("/api/decisions", body);
      expect([body, ...refusal(response)]).toEqual([body, 422, "invalid"]);
      expect(response.json.message).toMatch(sentence);
      expect(response.json.message).not.toContain("Secret");
    }
    expect(await list()).toEqual({ today: "2026-11-20", due: [], waiting: [], reviewed: [], archived_count: 0 });
  });
});

describe("changing one", () => {
  test("anything can be put right on the day it was recorded", async () => {
    itIs("2026-11-20");
    const { id } = await make({ why: "Pay", confidence: 90, review_on: "2026-12-20" });
    const response = await api.patch(`/api/decisions/${id}`, { title: "Turn it down", why: null, confidence: null, decided_on: "2026-11-19" });
    expect(response.json.decision).toMatchObject({ title: "Turn it down", why: null, confidence: null, decided_on: "2026-11-19", review_on: "2026-12-20", editable: true });
    expect((await list()).waiting).toEqual([response.json.decision]);
  });

  test("from the next day only the day to look again moves", async () => {
    itIs("2026-11-20");
    const { id } = await make({ why: "Pay", decided_on: "2026-11-10" });
    itIs("2026-11-21");
    expect((await list()).waiting[0]).toMatchObject({ editable: false });
    for (const body of [{ title: "Other" }, { why: null }, { expected: "All along" }, { confidence: 50 }, { decided_on: "2026-11-09" }, { why: "All along", review_on: "2026-12-01" }]) {
      expect([body, ...refusal(await api.patch(`/api/decisions/${id}`, body))]).toEqual([body, 409, "fixed"]);
    }
    expect((await list()).waiting[0]).toMatchObject({ title: "Take the job", why: "Pay", expected: null, confidence: null, decided_on: "2026-11-10", review_on: null });

    expect((await api.patch(`/api/decisions/${id}`, { review_on: "2026-12-01" })).json.decision).toMatchObject({ review_on: "2026-12-01" });
    expect((await api.patch(`/api/decisions/${id}`, { review_on: null })).json.decision).toMatchObject({ review_on: null });
    expect((await api.patch(`/api/decisions/${id}`, {})).status).toBe(200);
  });

  test("the day it is fixed is the owner's, not the server's", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    itIsAt("2026-11-20T21:30:00Z"); // 23:30 on the 20th
    const { id } = await make();
    itIsAt("2026-11-20T21:59:00Z");
    expect((await api.patch(`/api/decisions/${id}`, { why: "Pay" })).status).toBe(200);
    itIsAt("2026-11-20T22:01:00Z"); // the 21st there, still the 20th in UTC
    expect(refusal(await api.patch(`/api/decisions/${id}`, { why: "Hindsight" }))).toEqual([409, "fixed"]);
  });

  test("the days still have to be in order, whichever of them moved", async () => {
    itIs("2026-11-20");
    const { id } = await make({ decided_on: "2026-11-10", review_on: "2026-11-15" });
    for (const body of [{ review_on: "2026-11-10" }, { decided_on: "2026-11-15" }, { decided_on: "2026-11-21", review_on: "2026-12-01" }]) {
      expect([body, ...refusal(await api.patch(`/api/decisions/${id}`, body))]).toEqual([body, 422, "invalid"]);
    }
    expect((await api.patch(`/api/decisions/${id}`, { decided_on: "2026-11-15", review_on: "2026-11-16" })).status).toBe(200);
  });

  test("once looked at again, there is no day to move", async () => {
    itIs("2026-11-20");
    const { id } = await make({ review_on: "2026-12-01" });
    await api.post(`/api/decisions/${id}/review`, { verdict: "expected" });
    expect(refusal(await api.patch(`/api/decisions/${id}`, { review_on: "2026-12-02" }))).toEqual([409, "fixed"]);
  });
});

describe("how it turned out", () => {
  test("the outcome is kept beside what was expected, which does not change", async () => {
    itIs("2026-11-20");
    const made = await make({ expected: "Calmer evenings", review_on: "2026-12-10" });
    itIs("2026-12-12");
    const reviewed = (await api.post(`/api/decisions/${made.id}/review`, { verdict: "worse", outcome: "Longer days" })).json.decision;
    expect(reviewed).toEqual({ ...made, editable: false, verdict: "worse", outcome: "Longer days", reviewed_on: "2026-12-12" });
    expect(await list()).toMatchObject({ due: [], waiting: [], reviewed: [reviewed] });
  });

  test("sending it again puts it right and keeps the day it was first looked at", async () => {
    itIs("2026-11-20");
    const { id } = await make();
    await api.post(`/api/decisions/${id}/review`, { verdict: "worse", outcome: "Longer days" });
    itIs("2026-11-25");
    const again = async (body: unknown) => (await api.post(`/api/decisions/${id}/review`, body)).json.decision;
    expect(await again({ verdict: "better" })).toMatchObject({ verdict: "better", outcome: "Longer days", reviewed_on: "2026-11-20" });
    expect(await again({ verdict: "better", outcome: " " })).toMatchObject({ outcome: null, reviewed_on: "2026-11-20" });
  });

  test("it needs one of the three answers", async () => {
    itIs("2026-11-20");
    const { id } = await make();
    for (const body of [{}, { verdict: "great" }, { outcome: "Fine" }, { verdict: "better", outcome: 3 }]) {
      expect([body, ...refusal(await api.post(`/api/decisions/${id}/review`, body))]).toEqual([body, 422, "invalid"]);
    }
    expect((await list()).waiting).toHaveLength(1);
  });
});

describe("the list", () => {
  test("due from its day on, longest waiting first; then soonest, with no day last; then the latest looked at", async () => {
    itIs("2026-11-20");
    const never = await make();
    const later = await make({ review_on: "2026-12-20" });
    const sooner = await make({ review_on: "2026-12-02" });
    const onTheDay = await make({ review_on: "2026-12-01" });
    const overdue = await make({ review_on: "2026-11-25" });
    const first = await make({ review_on: "2026-11-24" });
    const second = await make();
    await api.post(`/api/decisions/${first.id}/review`, { verdict: "better" });
    itIs("2026-12-01");
    await api.post(`/api/decisions/${second.id}/review`, { verdict: "worse" });

    const all = await list();
    expect(all).toMatchObject({ today: "2026-12-01", archived_count: 0 });
    expect([ids(all.due), ids(all.waiting), ids(all.reviewed)]).toEqual([[overdue.id, onTheDay.id], [sooner.id, later.id, never.id], [second.id, first.id]]);
  });

  test("archived ones leave the list, are kept, and come back", async () => {
    itIs("2026-11-20");
    const due = await make({ decided_on: "2026-11-01", review_on: "2026-11-10" });
    const reviewed = await make();
    await api.post(`/api/decisions/${reviewed.id}/review`, { verdict: "better" });
    const kept = await make();
    for (const one of [due, reviewed]) expect((await api.post(`/api/decisions/${one.id}/archive`)).json.decision).toMatchObject({ id: one.id, archived: true });

    expect(await list()).toMatchObject({ due: [], waiting: [{ id: kept.id }], reviewed: [], archived_count: 2 });
    const archived = await list("?archived=1");
    expect(archived).toMatchObject({ due: [], waiting: [], archived_count: 2 });
    expect(ids(archived.reviewed).sort()).toEqual([due.id, reviewed.id].sort());

    expect((await api.post(`/api/decisions/${due.id}/unarchive`)).json.decision).toMatchObject({ archived: false });
    expect(await list()).toMatchObject({ due: [{ id: due.id }], archived_count: 1 });
  });
});

test("one that does not exist is not found, and none of it is open to someone signed out", async () => {
  for (const id of ["999", "x"]) {
    expect((await api.patch(`/api/decisions/${id}`, { title: "Other" })).status).toBe(404);
    expect((await api.post(`/api/decisions/${id}/review`, { verdict: "better" })).status).toBe(404);
    for (const action of ["archive", "unarchive"]) expect((await api.post(`/api/decisions/${id}/${action}`)).status).toBe(404);
  }
  const stranger = await client();
  expect((await stranger.get("/api/decisions")).status).toBe(401);
  expect((await stranger.post("/api/decisions", { title: "Mine" })).status).not.toBe(201);
  expect(await db().selectFrom("decisions").selectAll().execute()).toEqual([]);
});

test("a character the database cannot keep is refused with the field's own sentence", async () => {
  const { id } = await make();
  const sentences = {
    title: "Say what you decided, in at most 300 characters.",
    why: "Why is plain text, at most 20,000 characters.",
    expected: "What you expect is plain text, at most 20,000 characters.",
    client_uid: "The id of this save has to be plain text, at most 200 characters.",
  };
  for (const [field, message] of Object.entries(sentences)) {
    const made = await api.post("/api/decisions", { title: "Take the job", [field]: "a\u0000b" });
    expect([field, made.status, made.json]).toEqual([field, 422, { error: "invalid", message }]);
    if (field === "client_uid") continue;
    const changed = await api.patch(`/api/decisions/${id}`, { [field]: "a\u0000b" });
    expect([field, changed.status, changed.json]).toEqual([field, 422, { error: "invalid", message }]);
  }
  const reviewed = await api.post(`/api/decisions/${id}/review`, { verdict: "better", outcome: "a\u0000b" });
  expect([reviewed.status, reviewed.json]).toEqual([422, { error: "invalid", message: "How it turned out is plain text, at most 20,000 characters." }]);
});

test("after a review, the same day to look again is not a change", async () => {
  itIs("2026-11-20");
  const { id } = await make({ review_on: "2026-12-20" });
  await api.post(`/api/decisions/${id}/review`, { verdict: "better" });
  const same = await api.patch(`/api/decisions/${id}`, { title: "Take the other job", review_on: "2026-12-20" });
  expect(same.status).toBe(200);
  expect(same.json.decision).toMatchObject({ title: "Take the other job", review_on: "2026-12-20" });
  for (const review_on of ["2026-12-21", null]) expect(refusal(await api.patch(`/api/decisions/${id}`, { review_on }))).toEqual([409, "fixed"]);
});
