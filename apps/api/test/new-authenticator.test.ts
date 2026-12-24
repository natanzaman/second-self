import bcrypt from "bcryptjs";
import { PassThrough } from "node:stream";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { signInFailures, wrongAppCodes } from "../src/auth/throttle";
import { currentOtp, generateRecoveryCodes, setPassword } from "../src/auth/users";
import { signToken, verifyToken } from "../src/crypto";
import { db } from "../src/db";
import { Client, PASSWORD, app, client, count, createOwner, type Owner } from "./support/helpers";

// A lost phone must not be a lockout: the password and a recovery code set up
// a new authenticator app, and only a code from that new app switches over.

// The clock stands still early in a time step, so no code changes half-way through a test.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Math.floor(Date.now() / 30_000) * 30_000 + 5_000 }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

let addresses = 0;
/** One request with no session, each from its own address unless told otherwise. */
async function send(url: string, body: object, from = `192.0.2.${(addresses = (addresses % 250) + 1)}`) {
  return (await app()).inject({ method: "POST", url, remoteAddress: from, payload: { session: "token", ...body } });
}
const start = (owner: Owner, recovery_code: string, extra: object = {}) =>
  send("/api/authenticator", { email: owner.user.email, password: PASSWORD, recovery_code, ...extra });
const confirm = (started: { reset_id: string; secret: string }, extra: object = {}) =>
  send("/api/authenticator/confirm", { reset_id: started.reset_id, otp: codeOf(started), ...extra });
const signIn = (owner: Owner, code: object) => send("/api/session", { email: owner.user.email, password: PASSWORD, ...code });

const plain = (secret: string) => secret.replace(/ /g, "");
const codeOf = (started: { secret: string }) => currentOtp(plain(started.secret));
const wrongCodeOf = (started: { secret: string }) => (codeOf(started) === "123456" ? "654321" : "123456");
const row = () => db().selectFrom("users").selectAll().executeTakeFirstOrThrow();

async function ownerWithCodes(): Promise<{ owner: Owner; codes: string[] }> {
  const owner = await createOwner();
  return { owner, codes: await generateRecoveryCodes(owner.user) };
}

/** Everything old is refused and everything new works. */
async function expectSwitched(owner: Owner, oldCodes: string[], started: { secret: string }, fresh: string[]) {
  expect(fresh).toHaveLength(8);
  expect((await signIn(owner, { otp: currentOtp(owner.secret) })).statusCode).toBe(401);
  for (const code of oldCodes) expect((await signIn(owner, { recovery_code: code })).statusCode).toBe(401);
  // The code that confirmed is spent; the next one from the new app works.
  expect((await signIn(owner, { otp: codeOf(started) })).statusCode).toBe(401);
  const next = currentOtp(plain(started.secret), Date.now() + 30_000);
  expect((await signIn(owner, { otp: next })).statusCode).toBe(200);
  expect((await signIn(owner, { recovery_code: fresh[0] })).statusCode).toBe(200);
}

describe("a new authenticator app", () => {
  test("signed out, in a browser", async () => {
    const { owner, codes } = await ownerWithCodes();
    const elsewhere = await client();
    await elsewhere.signIn(owner);

    const web = await client();
    const started = await web.post("/api/authenticator", { email: owner.user.email, password: PASSWORD, recovery_code: codes[0] });
    expect(started.status).toBe(200);
    expect(Object.keys(started.json).sort()).toEqual(["otp_uri", "qr_svg", "reset_id", "secret"]);
    expect(started.json.otp_uri).toContain(plain(started.json.secret));
    expect(started.json.qr_svg).toContain("<svg");
    expect((await web.get("/api/entries")).status).toBe(401);

    const done = await web.post("/api/authenticator/confirm", { reset_id: started.json.reset_id, otp: codeOf(started.json) });
    expect(done.status).toBe(200);
    expect(Object.keys(done.json).sort()).toEqual(["csrf_token", "recovery_codes"]);
    expect((await web.get("/api/entries")).status).toBe(200);
    // The CSRF token in the reply is the new session's.
    expect((await web.post("/api/account/recovery-codes", { otp: "nonsense" })).status).toBe(401);
    expect((await elsewhere.get("/api/entries")).status).toBe(401);
    expect(await count("sessions")).toBe(1);
    await expectSwitched(owner, codes, started.json, done.json.recovery_codes);
  });

  test("signed out, on the iPhone, with no CSRF token and no cookie", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = await start(owner, codes[0]!);
    expect(started.statusCode).toBe(200);
    const done = await confirm(started.json());
    expect(done.statusCode).toBe(200);
    expect(done.cookies.filter((cookie) => cookie.name === "_second_self_session")).toEqual([]);
    const phone = new Client(await app());
    phone.bearer = done.json().token;
    expect((await phone.get("/api/entries")).status).toBe(200);
    await expectSwitched(owner, codes, started.json(), done.json().recovery_codes);
  });

  test.each(["cookie", "token"] as const)("signed in already (%s): the old session ends and the reply's replaces it", async (kind) => {
    const { owner, codes } = await ownerWithCodes();
    const me = await client();
    let old = "";
    if (kind === "cookie") {
      await me.signIn(owner);
      old = me.cookies.get("_second_self_session")!;
    } else {
      old = me.bearer = (await signIn(owner, { otp: currentOtp(owner.secret) })).json().token;
    }
    const started = await me.post("/api/authenticator", { email: owner.user.email, password: PASSWORD, recovery_code: codes[3], session: kind });
    expect(started.status).toBe(200);
    const done = await me.post("/api/authenticator/confirm", { reset_id: started.json.reset_id, otp: codeOf(started.json), session: kind });
    expect(done.status).toBe(200);
    if (kind === "token") me.bearer = done.json.token;
    expect((await me.get("/api/entries")).status).toBe(200);
    expect(await count("sessions")).toBe(1);

    const before = new Client(await app());
    if (kind === "cookie") before.cookies.set("_second_self_session", old);
    else before.bearer = old;
    expect((await before.get("/api/entries")).status).toBe(401);
    await expectSwitched(owner, codes, started.json, done.json.recovery_codes);
  });

  test("starting changes nothing and spends nothing", async () => {
    const { owner, codes } = await ownerWithCodes();
    const web = await client();
    await web.signIn(owner);
    const before = await row();
    expect((await start(owner, codes[0]!)).statusCode).toBe(200);
    expect(await row()).toEqual(before);
    expect((await web.get("/api/entries")).status).toBe(200);
    expect((await signIn(owner, { recovery_code: codes[0] })).statusCode).toBe(200);
  });

  test("a wrong code from the new app changes nothing, and can be tried again", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    const before = await row();
    const wrong = await confirm(started, { otp: wrongCodeOf(started) });
    expect([wrong.statusCode, wrong.json().error]).toEqual([422, "invalid_code"]);
    // The old app's code is not the new app's.
    expect((await confirm(started, { otp: currentOtp(owner.secret) })).json().error).toBe("invalid_code");
    expect(await row()).toEqual(before);
    expect((await confirm(started)).statusCode).toBe(200);
  });

  test("works when the stored secret cannot be read any more", async () => {
    const { owner, codes } = await ownerWithCodes();
    await db().updateTable("users").set({ otp_secret: "v1:bm90:dGhl:a2V5" }).execute();
    expect((await signIn(owner, { recovery_code: codes[1] })).statusCode).toBe(401); // the lockout
    const started = await start(owner, codes[0]!);
    expect(started.statusCode).toBe(200);
    expect((await confirm(started.json())).statusCode).toBe(200);
    const next = currentOtp(plain(started.json().secret), Date.now() + 30_000);
    expect((await signIn(owner, { otp: next })).statusCode).toBe(200);
  });
});

describe("what is refused", () => {
  test("a wrong password, a wrong code and an unknown email get one reply, for the same work", async () => {
    const { owner, codes } = await ownerWithCodes();
    const tries: [string, object][] = [
      ["wrong password", { password: "not the password" }],
      ["wrong code", { recovery_code: "aaaaa-bbbbb" }],
      ["empty code", { recovery_code: "" }],
      ["unknown email", { email: "nobody@example.com" }],
    ];
    await start(owner, codes[0]!); // the filler digests are made once
    const seen: unknown[] = [];
    for (const [, wrong] of tries) {
      const hashes = vi.spyOn(bcrypt, "compare");
      const queries = vi.spyOn(pg.Client.prototype, "query");
      const reply = await start(owner, codes[0]!, wrong);
      seen.push([reply.statusCode, reply.body, hashes.mock.calls.length, queries.mock.calls.length]);
      hashes.mockRestore();
      queries.mockRestore();
    }
    expect(seen[0]).toEqual([401, expect.stringContaining("invalid_credentials"), 9, expect.any(Number)]);
    for (const other of seen) expect(other).toEqual(seen[0]);

    // And no less work when fewer codes are left.
    await db().updateTable("users").set({ recovery_code_digests: JSON.stringify((await row()).recovery_code_digests.slice(0, 2)) as never }).execute();
    const hashes = vi.spyOn(bcrypt, "compare");
    await start(owner, codes[7]!);
    expect(hashes.mock.calls).toHaveLength(9);
  });

  test("an account whose setup was never finished", async () => {
    const { owner, codes } = await ownerWithCodes();
    await db().updateTable("users").set({ otp_confirmed_at: null }).execute();
    expect((await start(owner, codes[0]!)).statusCode).toBe(401);
  });

  test("a browser without its CSRF token, on both routes", async () => {
    const { owner, codes } = await ownerWithCodes();
    const web = await client();
    const body = { email: owner.user.email, password: PASSWORD, recovery_code: codes[0] };
    expect((await web.post("/api/authenticator", body, { csrf: false })).status).toBe(403);
    const started = await web.post("/api/authenticator", body);
    expect((await web.post("/api/authenticator/confirm", { reset_id: started.json.reset_id, otp: codeOf(started.json) }, { csrf: false })).status).toBe(403);
  });

  test("the ninth attempt from one address, counted together with sign-in", async () => {
    const { owner, codes } = await ownerWithCodes();
    const from = "198.51.100.7";
    const started = (await start(owner, codes[0]!)).json();
    for (let i = 0; i < 4; i += 1) await send("/api/authenticator", { email: owner.user.email, password: "wrong", recovery_code: "x" }, from);
    for (let i = 0; i < 4; i += 1) await send("/api/session", { email: owner.user.email, password: "wrong" }, from);
    const ninth = await send("/api/authenticator", { email: owner.user.email, password: PASSWORD, recovery_code: codes[0] }, from);
    expect([ninth.statusCode, ninth.json().error]).toEqual([429, "slow_down"]);
    const confirming = await send("/api/authenticator/confirm", { reset_id: started.reset_id, otp: codeOf(started) }, from);
    expect([confirming.statusCode, confirming.json().error]).toEqual([429, "slow_down"]);
  });

  test("failures count towards the guard, get its one reply under it, and the right secrets still pass", async () => {
    const { owner, codes } = await ownerWithCodes();
    await start(owner, "aaaaa-bbbbb");
    expect(signInFailures.hitsHeld("everyone")).toBe(1);
    await start(owner, codes[0]!);
    expect(signInFailures.hitsHeld("everyone")).toBe(1); // a success is not a failure

    for (let i = 0; i < 30; i += 1) signInFailures.record("everyone");
    const viaSignIn = await signIn(owner, { otp: "000000" });
    for (const reply of [await start(owner, "aaaaa-bbbbb"), await start(owner, codes[0]!, { password: "wrong" }), await send("/api/authenticator", {})]) {
      expect([reply.statusCode, reply.body]).toEqual([429, viaSignIn.body]);
    }
    expect((await start(owner, codes[0]!)).statusCode).toBe(200);
  });

  test("and gets the guarded reply while app codes are stopped", async () => {
    const { owner } = await ownerWithCodes();
    for (let i = 0; i < 10; i += 1) wrongAppCodes.record("everyone");
    expect((await start(owner, "aaaaa-bbbbb")).json().error).toBe("guarded");
  });
});

describe("a reset that no longer holds", () => {
  const expired = async (reply: ReturnType<typeof confirm>) => {
    const { statusCode, body } = await reply;
    expect([statusCode, JSON.parse(body).error]).toEqual([422, "reset_expired"]);
  };

  test("after 15 minutes", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    vi.setSystemTime(Date.now() + 14 * 60_000);
    expect((await confirm(started, { otp: wrongCodeOf(started) })).json().error).toBe("invalid_code");
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await expired(confirm(started));
  });

  test("tampered with, or a token made for something else", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    const [body, signature] = started.reset_id.split(".");
    const payload = verifyToken<object>("authenticator", started.reset_id)!;
    const forged = Buffer.from(JSON.stringify({ p: { ...payload, user_id: 999 }, e: null })).toString("base64url");
    await expired(confirm(started, { reset_id: `${forged}.${signature}` }));
    await expired(confirm(started, { reset_id: `${body}.` }));
    await expired(confirm(started, { reset_id: signToken("setup", payload, 900) }));
    await expired(confirm(started, { reset_id: signToken("setup", { user_id: owner.user.id }, 900) }));
    // And the reverse: with no owner yet, a reset cannot finish setup.
    await db().updateTable("users").set({ otp_confirmed_at: null }).execute();
    const setup = await send("/api/setup/confirm", { setup_id: started.reset_id, otp: codeOf(started) });
    expect(setup.json().error).toBe("setup_expired");
  });

  test("carries neither secret nor digest in the open", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    const open = Buffer.from(started.reset_id.split(".")[0], "base64url").toString("utf8");
    const { password_digest, recovery_code_digests } = await row();
    for (const secret of [plain(started.secret), password_digest, ...recovery_code_digests, codes[0]!]) expect(open).not.toContain(secret);
  });

  test("once its recovery code was used to sign in", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    expect((await signIn(owner, { recovery_code: codes[1] })).statusCode).toBe(200); // another code does not matter
    expect((await confirm(started, { otp: wrongCodeOf(started) })).json().error).toBe("invalid_code");
    expect((await signIn(owner, { recovery_code: codes[0] })).statusCode).toBe(200);
    await expired(confirm(started));
  });

  test("once the password changed", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    await setPassword(owner.user, "a brand new password for the journal");
    await expired(confirm(started));
  });

  test("once it was used", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    expect((await confirm(started)).statusCode).toBe(200);
    const after = await row();
    await expired(confirm(started, { otp: currentOtp(plain(started.secret), Date.now() + 30_000) }));
    expect(await row()).toEqual(after);
  });

  test("two confirms at once: one wins, and its codes are the ones that work", async () => {
    const { owner, codes } = await ownerWithCodes();
    // Two different resets, so nothing but the lock can settle it.
    const first = (await start(owner, codes[0]!)).json();
    const second = (await start(owner, codes[0]!)).json();
    const replies = await Promise.all([confirm(first), confirm(second), confirm(first), confirm(second)]);
    expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 422, 422, 422]);
    const winner = replies.find((reply) => reply.statusCode === 200)!.json();
    expect(await count("sessions")).toBe(1);
    expect((await signIn(owner, { recovery_code: winner.recovery_codes[0] })).statusCode).toBe(200);
  });

  test("a recovery code spent, or the password changed, while the confirm waits for the lock", async () => {
    const { owner, codes } = await ownerWithCodes();
    const started = (await start(owner, codes[0]!)).json();
    let reply!: ReturnType<typeof confirm>;
    await db()
      .transaction()
      .execute(async (tx) => {
        await tx.selectFrom("users").select("id").forUpdate().execute();
        reply = confirm(started);
        void reply.then(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 300)); // it is past its first check now
        await tx.updateTable("users").set({ password_digest: "changed meanwhile" }).execute();
      });
    await expired(reply);
    expect(await count("sessions")).toBe(0);
  });
});

// Whoever holds the lost phone may have a request already on its way when the
// owner switches over (or changes the password). It was allowed when it
// started; it must not write anything once the switch is done.
describe("a request already in flight when the account is switched over", () => {
  /** Holds the first call of a slow bcrypt step until opened; every later call runs as usual. */
  function holdFirst(step: "hash" | "compare") {
    const real = bcrypt[step].bind(bcrypt) as (...args: unknown[]) => Promise<unknown>;
    let open!: () => void;
    let arrive!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const reached = new Promise<void>((resolve) => (arrive = resolve));
    let first = true;
    vi.spyOn(bcrypt, step).mockImplementation((async (...args: unknown[]) => {
      if (first) {
        first = false;
        arrive();
        await gate;
      }
      return real(...args);
    }) as never);
    return { reached, open };
  }

  /** Holds the query that is about to add a session row. */
  function holdSessionInsert() {
    const real = pg.Client.prototype.query as (this: unknown, ...args: unknown[]) => unknown;
    let open!: () => void;
    let arrive!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const reached = new Promise<void>((resolve) => (arrive = resolve));
    let first = true;
    vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: unknown, ...args: unknown[]) {
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string }).text;
      if (first && /^insert into "sessions"/.test(text ?? "")) {
        first = false;
        arrive();
        return gate.then(() => real.apply(this, args));
      }
      return real.apply(this, args);
    } as never);
    return { reached, open };
  }

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const forgetStep = () => db().updateTable("users").set({ otp_last_used_step: null }).execute();
  /** The new app's code of the time step before: the switch then leaves this step's codes unspent, so nothing but the check itself refuses the old app's. */
  const earlierCodeOf = (started: { secret: string }) => currentOtp(plain(started.secret), Date.now() - 30_000);
  const refusedPlainly = (reply: { status?: number; statusCode?: number; json: unknown }) => {
    const body = (typeof reply.json === "function" ? reply.json() : reply.json) as { error?: string };
    expect([reply.status ?? reply.statusCode, body.error]).toEqual([401, "invalid_credentials"]);
  };

  /** The thief's phone, signed in, and the owner's reset, waiting for its last step. */
  async function thiefAndReset() {
    const { owner, codes } = await ownerWithCodes();
    const thief = new Client(await app());
    thief.bearer = (await signIn(owner, { recovery_code: codes[7] })).json().token;
    const started = (await start(owner, codes[0]!)).json();
    return { owner, codes, thief, started };
  }

  /** The switch stands: the owner's new session is the only one, and the owner's new codes and password work. */
  async function expectOwnerKeepsTheAccount(owner: Owner, done: Awaited<ReturnType<typeof confirm>>) {
    expect(done.statusCode).toBe(200);
    expect(await count("sessions")).toBe(1);
    const mine = new Client(await app());
    mine.bearer = done.json().token;
    expect((await mine.get("/api/entries")).status).toBe(200);
    expect((await row()).recovery_code_digests).toHaveLength(8);
    expect((await signIn(owner, { recovery_code: done.json().recovery_codes[0] })).statusCode).toBe(200);
  }

  test("new recovery codes: refused, and the owner's stay", async () => {
    const { owner, thief, started } = await thiefAndReset();
    const hold = holdFirst("hash");
    const late = thief.post("/api/account/recovery-codes", { otp: currentOtp(owner.secret) });
    await hold.reached;
    const done = await confirm(started, { otp: earlierCodeOf(started) });
    hold.open();
    refusedPlainly(await late);
    await expectOwnerKeepsTheAccount(owner, done);
  });

  test("a new password: refused, and the owner's stays", async () => {
    const { owner, thief, started } = await thiefAndReset();
    const hold = holdFirst("hash");
    const late = thief.post("/api/account/password", { current_password: PASSWORD, new_password: "the thief's own long password", otp: currentOtp(owner.secret) });
    await hold.reached;
    const done = await confirm(started, { otp: earlierCodeOf(started) });
    hold.open();
    refusedPlainly(await late);
    await expectOwnerKeepsTheAccount(owner, done);
  });

  test("signing every other device out: refused, and the owner stays signed in", async () => {
    const { owner, thief, started } = await thiefAndReset();
    const hold = holdFirst("compare");
    const late = thief.delete("/api/account/sessions", { body: { otp: currentOtp(owner.secret), recovery_code: "aaaaa-bbbbb" } });
    await hold.reached;
    const done = await confirm(started, { otp: earlierCodeOf(started) });
    hold.open();
    refusedPlainly(await late);
    await expectOwnerKeepsTheAccount(owner, done);
  });

  test.each(["the old app's code", "an old recovery code"])("signing in with %s, checked before the switch: refused", async (which) => {
    const { owner, codes, started } = await thiefAndReset();
    const hold = holdFirst("compare");
    const late = signIn(owner, which === "the old app's code" ? { otp: currentOtp(owner.secret) } : { recovery_code: codes[1] });
    await hold.reached;
    const done = await confirm(started, { otp: earlierCodeOf(started) });
    hold.open();
    refusedPlainly(await late);
    await expectOwnerKeepsTheAccount(owner, done);
  });

  test.each(["the old app's code", "an old recovery code"])("signing in with %s, about to add its session: the switch ends it", async (which) => {
    const { owner, codes, started } = await thiefAndReset();
    const hold = holdSessionInsert();
    const late = signIn(owner, which === "the old app's code" ? { otp: currentOtp(owner.secret) } : { recovery_code: codes[1] });
    await hold.reached;
    const confirming = confirm(started, { otp: earlierCodeOf(started) });
    await Promise.race([confirming, pause(500)]); // done, or waiting for the sign-in to finish
    hold.open();
    const [reply, done] = await Promise.all([late, confirming]);
    const thief = new Client(await app());
    thief.bearer = reply.json().token ?? "none";
    expect((await thief.get("/api/entries")).status).toBe(401);
    await expectOwnerKeepsTheAccount(owner, done);
  });

  test("signing in with the old password while the password is changed: refused", async () => {
    const { owner, codes } = await ownerWithCodes();
    const web = await client();
    await web.signIn(owner);
    await forgetStep();
    const hold = holdFirst("compare");
    const late = signIn(owner, { otp: currentOtp(owner.secret) });
    await hold.reached;
    const changed = await web.post("/api/account/password", { current_password: PASSWORD, new_password: "a brand new password for the journal", recovery_code: codes[0] });
    expect(changed.status).toBe(200);
    hold.open();
    refusedPlainly(await late);
    expect(await count("sessions")).toBe(1);
    expect((await web.get("/api/entries")).status).toBe(200);
    expect((await row()).otp_last_used_step).toBeNull(); // and its code is not spent
  });

  test("a sign-in finishing as the password changes is signed out by the change", async () => {
    const { owner, codes } = await ownerWithCodes();
    const web = await client();
    await web.signIn(owner);
    await forgetStep();
    const hold = holdSessionInsert();
    const late = signIn(owner, { otp: currentOtp(owner.secret) });
    await hold.reached;
    const changing = web.post("/api/account/password", { current_password: PASSWORD, new_password: "a brand new password for the journal", recovery_code: codes[0] });
    await Promise.race([changing, pause(500)]);
    hold.open();
    await late;
    expect((await changing).status).toBe(200);
    expect(await count("sessions")).toBe(1);
    expect((await web.get("/api/entries")).status).toBe(200);
  });

  test("a request from a session the owner has just ended writes nothing", async () => {
    const { owner, codes, thief } = await thiefAndReset();
    const web = await client();
    await web.signIn(owner);
    await forgetStep();
    const before = await row();
    const hold = holdFirst("hash");
    const late = thief.post("/api/account/recovery-codes", { otp: currentOtp(owner.secret) });
    await hold.reached;
    expect((await web.delete("/api/account/sessions", { body: { recovery_code: codes[1] } })).status).toBe(200);
    hold.open();
    refusedPlainly(await late);
    expect((await row()).recovery_code_digests).toEqual(before.recovery_code_digests.filter((_, index) => index !== 1));
  });
});

describe("notifications to the lost phone", () => {
  const devices = () => db().selectFrom("devices").select("push_token").execute();

  test("stop with the switch, and not before", async () => {
    const { owner, codes } = await ownerWithCodes();
    const phone = new Client(await app());
    phone.bearer = (await signIn(owner, { otp: currentOtp(owner.secret) })).json().token;
    expect((await phone.post("/api/devices", { platform: "ios", push_token: "fake-lost-phone" })).status).toBe(201);
    const started = (await start(owner, codes[0]!)).json();
    await confirm(started, { otp: wrongCodeOf(started) });
    expect(await devices()).toHaveLength(1);

    const done = await confirm(started);
    expect(done.statusCode).toBe(200);
    expect(await devices()).toEqual([]);
    // This device registers again with its new session.
    phone.bearer = done.json().token;
    expect((await phone.post("/api/devices", { platform: "ios", push_token: "fake-this-phone" })).status).toBe(201);
    expect(await devices()).toEqual([{ push_token: "fake-this-phone" }]);
  });

  test("do not come back through a registration already in flight", async () => {
    const { owner, codes } = await ownerWithCodes();
    const token = (await signIn(owner, { otp: currentOtp(owner.secret) })).json().token;
    const started = (await start(owner, codes[0]!)).json();
    // Signed in when its headers arrive; its body comes only after the switch.
    const body = new PassThrough();
    const late = (await app()).inject({ method: "POST", url: "/api/devices", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, payload: body });
    void late.then(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await confirm(started)).statusCode).toBe(200);
    body.end(JSON.stringify({ platform: "ios", push_token: "fake-lost-phone" }));
    const reply = await late;
    expect([reply.statusCode, reply.json().error]).toEqual([401, "signed_out"]);
    expect(await devices()).toEqual([]);
  });
});
