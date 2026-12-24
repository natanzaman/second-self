import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../src/db";
import { fireTrackNudges } from "../src/domain/reminder-engine";
import { createTrack } from "../src/domain/tracks";
import { setChannels, type PushMessage } from "../src/notify";
import { type Client, client, createOwner } from "./support/helpers";
import { resetPhase2 } from "./support/phase2";

// A track's cue: the owner's own words for when they will do it, or, for
// something they are stopping, what they do instead.

describe("track cues", () => {
  let api: Client;
  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  const make = (body: Record<string, unknown>) => api.post("/api/tracks", body);

  test("a cue is set, trimmed, changed, left alone when not sent, and cleared with null or a blank", async () => {
    const made = await make({ kind: "daily", title: "Read", cue: "  after my morning coffee " });
    expect([made.status, made.json.track.cue]).toEqual([201, "after my morning coffee"]);
    const url = `/api/tracks/${made.json.track.id}`;

    // An app that does not know of cues sends none: it stays.
    expect((await api.patch(url, { title: "Read 10 pages", nudge_time: "08:00" })).json.track).toMatchObject({ title: "Read 10 pages", cue: "after my morning coffee" });
    expect((await api.patch(url, { cue: "after dinner" })).json.track.cue).toBe("after dinner");
    expect((await api.get(url)).json.track.cue).toBe("after dinner");
    expect((await api.get("/api/tracks")).json.tracks[0].cue).toBe("after dinner");
    expect((await api.patch(url, { cue: "   " })).json.track.cue).toBeNull();
    await api.patch(url, { cue: "after dinner" });
    expect((await api.patch(url, { cue: null })).json.track.cue).toBeNull();
  });

  test("weekly and stop-doing tracks take one; a track made without one, or with a blank, has none", async () => {
    expect((await make({ kind: "weekly", title: "Gym", times_per_week: 2, cue: "when I leave work" })).json.track.cue).toBe("when I leave work");
    expect((await make({ kind: "avoid", title: "No smoking", cue: "when I want a cigarette, I walk round the block" })).json.track.cue).toBe("when I want a cigarette, I walk round the block");
    expect((await make({ kind: "daily", title: "Walk" })).json.track.cue).toBeNull();
    expect((await make({ kind: "daily", title: "Stretch", cue: " " })).json.track.cue).toBeNull();
  });

  test("a goal has none: refused in a plain sentence, when made and when changed", async () => {
    const refused = await make({ kind: "goal", title: "Run a half marathon", cue: "after work" });
    expect([refused.status, refused.json.message]).toEqual([422, "A goal track has no cue."]);
    const goal = await make({ kind: "goal", title: "Run a half marathon", cue: null });
    expect([goal.status, goal.json.track.cue]).toEqual([201, null]);
    const changed = await api.patch(`/api/tracks/${goal.json.track.id}`, { cue: "after work" });
    expect([changed.status, changed.json.message]).toEqual([422, "A goal track has no cue."]);
  });

  test("at most 200 characters once trimmed; anything else is refused in a plain sentence", async () => {
    expect((await make({ kind: "daily", title: "Read", cue: ` ${"a".repeat(200)} ` })).json.track.cue).toHaveLength(200);
    for (const cue of ["a".repeat(201), 7]) {
      const refused = await make({ kind: "daily", title: "Read", cue });
      expect([refused.status, refused.json.message]).toEqual([422, "Keep the cue to 200 characters of plain text."]);
    }
  });

  test("the database refuses a blank one", async () => {
    const track = await createTrack({ kind: "daily", title: "Read" }, "2026-12-03");
    await expect(db().updateTable("tracks").set({ cue: "  " }).where("id", "=", track.id).execute()).rejects.toThrow(/tracks_cue_check/);
  });
});

describe("a cue in the nudge", () => {
  const TODAY = "2026-12-03";
  const NOW = new Date(`${TODAY}T07:30:00Z`);

  async function track(cue: string | null): Promise<number> {
    const id = (await createTrack({ kind: "daily", title: "Read 10 pages", nudge_time: "07:30", started_on: "2026-11-23", cue }, TODAY)).id;
    await db().updateTable("tracks").set({ nudge_set_at: new Date("2026-11-01T00:00:00Z") }).where("id", "=", id).execute();
    return id;
  }

  beforeEach(async () => {
    await resetPhase2();
    const owner = await createOwner();
    await db().updateTable("users").set({ time_zone: "Europe/Lisbon" }).where("id", "=", owner.user.id).execute();
    await db().insertInto("devices").values({ user_id: owner.user.id, platform: "ios", push_token: "a1b2c3d4e5f60718" }).execute();
  });
  afterEach(() => setChannels(null));

  test("the nudge says the cue under the title, a track without one sends its title alone, and nothing is logged", async () => {
    const messages: PushMessage[] = [];
    setChannels({ ios: { configured: () => true, send: async (_token, message) => (messages.push(message), "sent") } });
    const written: string[] = [];
    const spies = [
      ...(["log", "info", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.join(" ")))),
      ...[process.stdout, process.stderr].map((stream) => vi.spyOn(stream, "write").mockImplementation((chunk) => (written.push(String(chunk)), true))),
    ];
    const cued = await track("after my morning coffee");
    const plain = await track(null);
    await fireTrackNudges(NOW);
    for (const spy of spies) spy.mockRestore();

    expect(messages).toEqual([
      { track_id: cued, title: "Read 10 pages", body: "after my morning coffee", url: `/tracks/${cued}` },
      { track_id: plain, title: "Read 10 pages", url: `/tracks/${plain}` },
    ]);
    expect(written.join("\n")).not.toContain("coffee");
  });
});
