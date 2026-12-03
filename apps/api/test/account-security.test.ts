import { describe, expect, test } from "vitest";
import { currentOtp, generateRecoveryCodes } from "../src/auth/users";
import { db } from "../src/db";
import { Client, PASSWORD, client, count, createOwner, type Owner } from "./support/helpers";

// A lost or stolen phone must be cut off from the account: the owner sees every
// signed-in device, can end any of them, change the password and make new
// recovery codes.

const NEW_PASSWORD = "a brand new password for the journal";

/** A code that has not been spent yet: each time step's code works only once, so forget the last one used. */
async function freshOtp(owner: Owner): Promise<string> {
  await db().updateTable("users").set({ otp_last_used_step: null }).where("id", "=", owner.user.id).execute();
  return currentOtp(owner.secret);
}

async function phone(api: Client, owner: Owner, otp: string, userAgent = "SecondSelf/1 iPhone"): Promise<Client> {
  const response = await api.app.inject({
    method: "POST",
    url: "/api/session",
    headers: { "user-agent": userAgent },
    payload: { email: owner.user.email, password: PASSWORD, otp, session: "token" },
  });
  expect(response.statusCode).toBe(200);
  const other = new Client(api.app);
  other.bearer = response.json().token;
  return other;
}

describe("signed-in devices", () => {
  test("are listed with what they are and which is this one, and never their token", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const iphone = await phone(web, owner, await freshOtp(owner));

    const listed = await web.get("/api/account/sessions");
    expect(listed.status).toBe(200);
    expect(listed.json.sessions).toHaveLength(2);
    const kinds = listed.json.sessions.map((session: { kind: string; current: boolean }) => [session.kind, session.current]).sort();
    expect(kinds).toEqual([
      ["cookie", true],
      ["token", false],
    ]);
    const token = listed.json.sessions.find((session: { kind: string }) => session.kind === "token");
    expect(token.user_agent).toBe("SecondSelf/1 iPhone");
    expect(Object.keys(token).sort()).toEqual(["created_at", "current", "id", "kind", "last_seen_at", "user_agent"]);
    const raw = JSON.stringify(listed.json);
    for (const row of await db().selectFrom("sessions").select(["token_digest", "csrf_secret"]).execute()) {
      expect(raw).not.toContain(row.token_digest);
      expect(raw).not.toContain(row.csrf_secret);
    }
    expect(raw).not.toContain(iphone.bearer!);

    // The phone sees itself as the current one.
    const fromPhone = await iphone.get("/api/account/sessions");
    expect(fromPhone.json.sessions.find((session: { current: boolean }) => session.current).kind).toBe("token");
  });

  test("need a sign-in, and CSRF for a browser", async () => {
    const owner = await createOwner();
    const api = await client();
    expect((await api.get("/api/account/sessions")).status).toBe(401);
    expect((await api.delete("/api/account/sessions")).status).toBe(401);
    expect((await api.delete("/api/account/sessions/1")).status).toBe(401);
    expect((await api.post("/api/account/password", { current_password: PASSWORD, new_password: NEW_PASSWORD })).status).toBe(401);
    expect((await api.post("/api/account/recovery-codes", { otp: "123456" })).status).toBe(401);

    await api.signIn(owner);
    expect((await api.delete("/api/account/sessions", { csrf: false, body: { otp: await freshOtp(owner) } })).status).toBe(403);
    expect((await api.post("/api/account/password", { current_password: PASSWORD, new_password: NEW_PASSWORD, otp: await freshOtp(owner) }, { csrf: false })).status).toBe(403);
    expect((await api.post("/api/account/recovery-codes", { otp: await freshOtp(owner) }, { csrf: false })).status).toBe(403);
  });

  test("one can be ended by its id, and then opens nothing", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const iphone = await phone(web, owner, await freshOtp(owner));
    const id = (await web.get("/api/account/sessions")).json.sessions.find((session: { kind: string }) => session.kind === "token").id;

    // Another device's session ends only with a current code.
    const bare = await web.delete(`/api/account/sessions/${id}`);
    expect([bare.status, bare.json.error]).toEqual([401, "invalid_credentials"]);
    const wrongCode = currentOtp(owner.secret) === "123456" ? "654321" : "123456";
    expect((await web.delete(`/api/account/sessions/${id}`, { body: { otp: wrongCode } })).status).toBe(401);
    expect((await iphone.get("/api/entries")).status).toBe(200);

    const ended = await web.delete(`/api/account/sessions/${id}`, { body: { otp: await freshOtp(owner) } });
    expect(ended.status).toBe(200);
    expect(ended.json.sessions).toHaveLength(1);
    expect((await iphone.get("/api/entries")).status).toBe(401);
    expect((await web.get("/api/entries")).status).toBe(200);

    expect((await web.delete(`/api/account/sessions/${id}`, { body: { otp: await freshOtp(owner) } })).status).toBe(404);
    expect((await web.delete("/api/account/sessions/not-a-number")).status).toBe(404);
  });

  test("ending this one signs this device out", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const id = (await web.get("/api/account/sessions")).json.sessions[0].id;
    expect((await web.delete(`/api/account/sessions/${id}`)).status).toBe(200);
    expect((await web.get("/api/entries")).status).toBe(401);
  });

  test("every other one can be ended at once", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const first = await phone(web, owner, await freshOtp(owner));
    const second = await phone(web, owner, await freshOtp(owner), "Another iPhone");
    expect(await count("sessions")).toBe(3);

    const bare = await first.delete("/api/account/sessions");
    expect([bare.status, bare.json.error]).toEqual([401, "invalid_credentials"]);
    expect((await second.get("/api/entries")).status).toBe(200);

    const ended = await first.delete("/api/account/sessions", { body: { otp: await freshOtp(owner) } });
    expect(ended.status).toBe(200);
    expect(ended.json.sessions).toHaveLength(1);
    expect(ended.json.sessions[0].current).toBe(true);
    expect((await first.get("/api/entries")).status).toBe(200);
    expect((await second.get("/api/entries")).status).toBe(401);
    expect((await web.get("/api/entries")).status).toBe(401);
  });

  test("another account's sessions are never listed or ended", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const stranger = await db().insertInto("users").values({ email: "other@example.com", password_digest: "x", recovery_code_digests: JSON.stringify([]) as never }).returning("id").executeTakeFirstOrThrow();
    const theirs = await db()
      .insertInto("sessions")
      .values({ user_id: stranger.id, kind: "token", token_digest: "f".repeat(64), csrf_secret: "s", user_agent: null, expires_at: new Date(Date.now() + 86_400_000) })
      .returning("id")
      .executeTakeFirstOrThrow();

    expect((await web.get("/api/account/sessions")).json.sessions).toHaveLength(1);
    expect((await web.delete(`/api/account/sessions/${theirs.id}`, { body: { otp: await freshOtp(owner) } })).status).toBe(404);
    expect((await web.delete("/api/account/sessions", { body: { otp: await freshOtp(owner) } })).status).toBe(200);
    expect(await count("sessions")).toBe(2);
  });
});

describe("changing the password", () => {
  test("needs the current password and a code, and ends every other session", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const iphone = await phone(web, owner, await freshOtp(owner));

    const noCode = await web.post("/api/account/password", { current_password: PASSWORD, new_password: NEW_PASSWORD });
    expect([noCode.status, noCode.json.error]).toEqual([401, "invalid_credentials"]);
    const wrongPassword = await web.post("/api/account/password", { current_password: "not the password", new_password: NEW_PASSWORD, otp: await freshOtp(owner) });
    expect([wrongPassword.status, wrongPassword.json.error]).toEqual([401, "invalid_credentials"]);
    const wrongCode = currentOtp(owner.secret) === "123456" ? "654321" : "123456";
    expect((await web.post("/api/account/password", { current_password: PASSWORD, new_password: NEW_PASSWORD, otp: wrongCode })).status).toBe(401);
    const tooShort = await web.post("/api/account/password", { current_password: PASSWORD, new_password: "short", otp: await freshOtp(owner) });
    expect(tooShort.status).toBe(422);
    expect((await iphone.get("/api/entries")).status).toBe(200); // nothing changed yet

    const changed = await web.post("/api/account/password", { current_password: PASSWORD, new_password: NEW_PASSWORD, otp: await freshOtp(owner) });
    expect(changed.status).toBe(200);
    expect(changed.json).toEqual({ sessions_ended: 1 });
    expect((await iphone.get("/api/entries")).status).toBe(401);
    expect((await web.get("/api/entries")).status).toBe(200);

    // The new password signs in; the old one does not.
    const fresh = await client();
    const old = await fresh.post("/api/session", { email: owner.user.email, password: PASSWORD });
    expect(old.json.error).toBe("invalid_credentials");
    expect((await fresh.post("/api/session", { email: owner.user.email, password: NEW_PASSWORD })).json.error).toBe("otp_required");
  });

  test("takes a recovery code in place of the app code, and spends it", async () => {
    const owner = await createOwner();
    const [code] = await generateRecoveryCodes(owner.user);
    const web = await client();
    await web.signIn(owner);

    expect((await web.post("/api/account/password", { current_password: PASSWORD, new_password: NEW_PASSWORD, recovery_code: code })).status).toBe(200);
    expect((await web.get("/api/session")).json.user.recovery_codes_left).toBe(7);
    expect((await web.post("/api/account/password", { current_password: NEW_PASSWORD, new_password: PASSWORD, recovery_code: code })).status).toBe(401);
  });

  test("wrong attempts count against the sign-in throttle", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    let last = 0;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      last = (await web.post("/api/account/password", { current_password: "guess guess guess", new_password: NEW_PASSWORD, otp: "000000" })).status;
    }
    expect(last).toBe(429);
    // And the right answer waits too, once the limit is hit.
    const right = await web.post("/api/account/password", { current_password: PASSWORD, new_password: NEW_PASSWORD, otp: await freshOtp(owner) });
    expect(right.status).toBe(429);
  });
});

describe("new recovery codes", () => {
  test("need a current code, are shown once, and replace the old ones", async () => {
    const owner = await createOwner();
    const [old] = await generateRecoveryCodes(owner.user);
    const web = await client();
    await web.signIn(owner);

    const wrongCode = currentOtp(owner.secret) === "123456" ? "654321" : "123456";
    const refused = await web.post("/api/account/recovery-codes", { otp: wrongCode });
    expect([refused.status, refused.json.error]).toEqual([401, "invalid_credentials"]);
    expect((await web.post("/api/account/recovery-codes", {})).status).toBe(401);

    const made = await web.post("/api/account/recovery-codes", { otp: await freshOtp(owner) });
    expect(made.status).toBe(200);
    expect(made.json.recovery_codes).toHaveLength(8);
    expect(made.json.recovery_codes).not.toContain(old);

    const signIn = await client();
    expect((await signIn.post("/api/session", { email: owner.user.email, password: PASSWORD, recovery_code: old })).status).toBe(401);
    expect((await signIn.post("/api/session", { email: owner.user.email, password: PASSWORD, recovery_code: made.json.recovery_codes[0] })).status).toBe(200);
  });

  test("wrong codes count against the sign-in throttle", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const wrongCode = currentOtp(owner.secret) === "123456" ? "654321" : "123456";
    let last = 0;
    for (let attempt = 0; attempt < 10; attempt += 1) last = (await web.post("/api/account/recovery-codes", { otp: wrongCode })).status;
    expect(last).toBe(429);
  });
});

describe("a stolen session cannot keep the owner out", () => {
  test("ending other sessions takes a recovery code in place of the app code, and spends it", async () => {
    const owner = await createOwner();
    const [code] = await generateRecoveryCodes(owner.user);
    const web = await client();
    await web.signIn(owner);
    const iphone = await phone(web, owner, await freshOtp(owner));

    expect((await web.delete("/api/account/sessions", { body: { recovery_code: code } })).status).toBe(200);
    expect((await iphone.get("/api/entries")).status).toBe(401);
    expect((await web.get("/api/session")).json.user.recovery_codes_left).toBe(7);
    expect((await web.delete("/api/account/sessions", { body: { recovery_code: code } })).status).toBe(401);
  });

  test("a session that tries to end the others with wrong codes is slowed down", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    let last = 0;
    for (let attempt = 0; attempt < 10; attempt += 1) last = (await web.delete("/api/account/sessions", { body: { otp: "000000" } })).status;
    expect(last).toBe(429);
  });

  test("signing in can end every other session", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const thief = await phone(web, owner, await freshOtp(owner));

    const owners = await client();
    const signedIn = await owners.post("/api/session", { email: owner.user.email, password: PASSWORD, otp: await freshOtp(owner), end_other_sessions: true });
    expect(signedIn.status).toBe(200);
    expect((await thief.get("/api/entries")).status).toBe(401);
    expect((await web.get("/api/entries")).status).toBe(401);
    expect((await owners.get("/api/entries")).status).toBe(200);
    expect(await count("sessions")).toBe(1);
  });

  test("without the option, signing in leaves the other sessions alone", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const owners = await client();
    expect((await owners.post("/api/session", { email: owner.user.email, password: PASSWORD, otp: await freshOtp(owner) })).status).toBe(200);
    expect((await web.get("/api/entries")).status).toBe(200);
  });
});
