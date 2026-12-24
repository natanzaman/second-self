import { beforeEach, describe, expect, it, vi } from "vitest";

// Confirming a new authenticator app swaps this device's session for a new
// one. A request sent with the old session may be refused meanwhile; that must
// not count as being signed out, or the new recovery codes, shown only once,
// would vanish with the screen and the phone would forget its new token.

const fake = vi.hoisted(() => ({ os: "web", stored: new Map<string, string>(), token: null as string | null }));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return fake.os;
    },
  },
}));
vi.mock("./storage", () => ({
  tokens: { get: async () => fake.token, set: async (token: string) => void (fake.token = token), clear: async () => void (fake.token = null) },
  getItem: async (name: string) => fake.stored.get(name) ?? null,
  setItem: async (name: string, value: string) => void fake.stored.set(name, value),
  removeItem: async (name: string) => void fake.stored.delete(name),
}));

/** Replies are handed out by the test, in the order it chooses. */
let waiting: { url: string; body: Record<string, unknown>; reply(status: number, body: object): void }[] = [];
const to = (path: string) => {
  const index = waiting.findIndex((request) => request.url.endsWith(path));
  return waiting.splice(index, 1)[0]!;
};

beforeEach(() => {
  vi.resetModules();
  fake.stored.clear();
  fake.token = "old-token";
  waiting = [];
  vi.stubGlobal("fetch", (url: string, init: { body?: string }) =>
    new Promise((resolve) => waiting.push({ url, body: JSON.parse(init.body ?? "{}"), reply: (status, body) => resolve(Response.json(body, { status })) })),
  );
});

async function load(os: string) {
  fake.os = os;
  const account = await import("../src/lib/api");
  const signedOut = vi.fn();
  account.whenSignedOut(signedOut);
  return { account, signedOut };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const refused = { error: "signed_out", message: "Sign in to continue." };

describe.each(["web", "ios"])("confirming a new authenticator app (%s)", (os) => {
  it("asks for the kind of session this device keeps, and keeps it", async () => {
    const { account } = await load(os);
    fake.stored.set("signing-out", "1"); // an earlier sign-out the server never heard of
    const confirming = account.confirmNewAuthenticator({ reset_id: "fake-reset", otp: "123456" });
    await settle();
    const request = to("/api/authenticator/confirm");
    expect(request.body).toEqual({ reset_id: "fake-reset", otp: "123456", session: os === "web" ? "cookie" : "token" });
    request.reply(200, { recovery_codes: ["a"], csrf_token: "new", ...(os === "web" ? {} : { token: "new-token" }) });
    expect((await confirming).recovery_codes).toEqual(["a"]);
    expect(fake.token).toBe(os === "web" ? "old-token" : "new-token");
    expect(await account.signOutPending()).toBe(false); // or the next refresh would end the new session
  });

  it.each(["before", "after"])("is not undone by an old request refused %s the reply", async (order) => {
    const { account, signedOut } = await load(os);
    const old = account.api("/api/entries").catch((error: Error) => error);
    const confirming = account.confirmNewAuthenticator({ reset_id: "fake-reset", otp: "123456" });
    await settle();
    const done = () => to("/api/authenticator/confirm").reply(200, { recovery_codes: ["a"], csrf_token: "new", token: "new-token" });
    if (order === "before") {
      to("/api/entries").reply(401, refused);
      await old;
      done();
      await confirming;
    } else {
      done();
      await confirming;
      to("/api/entries").reply(401, refused);
      await old;
    }
    expect(signedOut).not.toHaveBeenCalled();
    expect(fake.token).toBe(os === "web" ? "old-token" : "new-token");
  });

  it("still notices a session that ends later", async () => {
    const { account, signedOut } = await load(os);
    const failing = account.confirmNewAuthenticator({ reset_id: "fake-reset", otp: "000000" }).catch((error: Error) => error);
    await settle();
    to("/api/authenticator/confirm").reply(422, { error: "invalid_code", message: "no" });
    await failing;
    const later = account.api("/api/entries").catch((error: Error) => error);
    await settle();
    to("/api/entries").reply(401, refused);
    await later;
    expect(signedOut).toHaveBeenCalledOnce();
  });
});
