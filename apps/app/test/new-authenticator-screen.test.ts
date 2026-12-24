import { beforeEach, describe, expect, it, vi } from "vitest";

// The confirm of a new authenticator app kills the old recovery codes and
// shows the new ones once. If its reply is lost, or the page closes before the
// codes are saved, the app has to remember that and say so.

const fake = vi.hoisted(() => ({
  stored: new Map<string, string>(),
  cells: [] as unknown[],
  next: 0,
  push: { on: false, result: "enabled" as string | Error, registered: 0 },
}));

// Just enough of React to run the screen's hook by hand: state kept by position.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const at = fake.next++;
    if (!(at in fake.cells)) fake.cells[at] = initial;
    return [fake.cells[at], (value: unknown) => void (fake.cells[at] = value)];
  },
  useRef: (initial: unknown) => {
    const at = fake.next++;
    if (!(at in fake.cells)) fake.cells[at] = { current: initial };
    return fake.cells[at];
  },
}));
vi.mock("react-native", () => ({ Platform: { OS: "web" }, View: "View" }));
vi.mock("expo-clipboard", () => ({}));
vi.mock("../src/theme", () => ({ size: {} }));
vi.mock("../src/ui/controls", () => ({}));
vi.mock("../src/ui/Enrollment", () => ({}));
vi.mock("../src/ui/RecoveryCodes", () => ({}));
vi.mock("../src/ui/Text", () => ({}));
vi.mock("./storage", () => ({
  tokens: { get: async () => null, set: async () => undefined, clear: async () => undefined },
  getItem: async (name: string) => fake.stored.get(name) ?? null,
  setItem: async (name: string, value: string) => void fake.stored.set(name, value),
  removeItem: async (name: string) => void fake.stored.delete(name),
}));
vi.mock("./thisDevice", () => ({
  pushEnabled: async () => fake.push.on,
  enablePush: async () => {
    fake.push.registered += 1;
    if (fake.push.result instanceof Error) throw fake.push.result;
    return fake.push.result;
  },
}));

import { useNewAuthenticator } from "../src/screens/NewAuthenticator";

const FLAG = "new-recovery-codes-unsaved";
const GONE = "The change may already have gone through. Sign in with a code from the new app, then make new recovery codes in Settings: the old ones no longer work.";
const CODES = ["fake1-codes", "fake2-codes"];
const STARTED = { secret: "FAKE", otp_uri: "otpauth://fake", qr_svg: "<svg/>", reset_id: "fake-reset" };

type Answer = { status: number; body: object } | "lost";
let answers: Answer[] = [];
/** What was stored on the device at the moment each confirm was sent. */
let storedWhenSent: Map<string, string>[] = [];

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const flow = () => {
  fake.next = 0;
  return useNewAuthenticator({ email: "owner@example.com", password: "a fake password", recoveryCode: "aaaaa-bbbbb" });
};
async function started() {
  flow().start();
  await settle();
  expect(flow().started).toEqual(STARTED);
}
async function confirm(answer: Answer) {
  answers.push(answer);
  flow().setOtp("123456");
  flow().confirm();
  await settle();
  return flow();
}
const refusal = (status: number, error: string) => ({ status, body: { error, message: `server says ${error}` } });

beforeEach(() => {
  fake.stored.clear();
  fake.cells = [];
  fake.push = { on: false, result: "enabled", registered: 0 };
  answers = [];
  storedWhenSent = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (!url.endsWith("/confirm")) return Response.json(STARTED);
    storedWhenSent.push(new Map(fake.stored));
    const answer = answers.shift()!;
    if (answer === "lost") throw new TypeError("Failed to fetch");
    return Response.json(answer.body, { status: answer.status });
  });
});

describe("when the confirm's reply was lost", () => {
  it.each([
    ["the reset is used up", refusal(422, "reset_expired")],
    ["this browser's session is gone, so its CSRF token is stale", refusal(403, "csrf")],
  ])("and trying again finds %s: it says how to get back in", async (_, answer) => {
    await started();
    await confirm("lost");
    const after = await confirm(answer);
    expect(after.problem).toBe(GONE);
    expect(after.started).toBeNull();
    expect(fake.stored.has(FLAG)).toBe(true);
  });

  it("a server error is no answer either", async () => {
    await started();
    await confirm(refusal(500, "error"));
    expect((await confirm(refusal(422, "reset_expired"))).problem).toBe(GONE);
    expect(fake.stored.has(FLAG)).toBe(true);
  });

  it("being slowed down does not settle it", async () => {
    await started();
    await confirm("lost");
    await confirm(refusal(429, "slow_down"));
    expect((await confirm(refusal(403, "csrf"))).problem).toBe(GONE);
  });
});

describe("the note that the new recovery codes are not saved yet", () => {
  it("is made before the confirm is sent, holds nothing secret, and stays while the codes are shown", async () => {
    await started();
    expect(fake.stored.has(FLAG)).toBe(false);
    const after = await confirm({ status: 200, body: { recovery_codes: CODES, csrf_token: "fake" } });
    expect(after.codes).toEqual(CODES);
    expect(storedWhenSent[0]!.get(FLAG)).toBe("1");
    expect([...fake.stored]).toEqual([[FLAG, "1"]]);
  });

  it.each([
    ["a wrong code", 422, "invalid_code"],
    ["a reset that no longer holds", 422, "reset_expired"],
    ["a stale page", 403, "csrf"],
    ["too many attempts", 429, "slow_down"],
  ])("goes when the server refused outright: %s", async (_, status, error) => {
    await started();
    const after = await confirm(refusal(status, error));
    expect(after.problem).not.toBe(GONE);
    expect(storedWhenSent[0]!.get(FLAG)).toBe("1");
    expect(fake.stored.has(FLAG)).toBe(false);
  });

  it("goes when a wrong code shows that the lost confirm never went through", async () => {
    await started();
    await confirm("lost");
    expect(fake.stored.has(FLAG)).toBe(true);
    await confirm(refusal(422, "invalid_code"));
    expect(fake.stored.has(FLAG)).toBe(false);
  });

  it("is not cleared by a later attempt when an earlier one left it", async () => {
    fake.stored.set(FLAG, "1");
    await started();
    await confirm(refusal(422, "invalid_code"));
    expect(fake.stored.has(FLAG)).toBe(true);
  });
});

describe("notifications on this device", () => {
  const done = { status: 200, body: { recovery_codes: CODES, csrf_token: "fake" } };

  it("are registered again after the switch when they were on", async () => {
    fake.push.on = true;
    await started();
    await confirm(done);
    expect(fake.push.registered).toBe(1);
  });

  it("are left alone when they were off, or when nothing changed", async () => {
    await started();
    await confirm(done);
    fake.push.on = true;
    fake.cells = [];
    await started();
    await confirm(refusal(422, "invalid_code"));
    expect(fake.push.registered).toBe(0);
  });

  it("never cost the owner the new codes when that fails, and it says so", async () => {
    fake.push = { on: true, result: new Error("no"), registered: 0 };
    await started();
    const after = await confirm(done);
    expect(after.codes).toEqual(CODES);
    expect(after).toMatchObject({ pushLost: true });
  });
});
