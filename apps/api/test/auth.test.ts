import { db } from "../src/db";
import { describe, expect, test } from "vitest";
import { currentOtp, generateRecoveryCodes } from "../src/auth/users";
import { PASSWORD, client, count, createOwner, firstAsset, textEntry } from "./support/helpers";

describe("the account", () => {
  test("first run: create the account, confirm the second factor, receive recovery codes", async () => {
    const api = await client();
    expect((await api.get("/api/session")).json.state).toBe("setup_required");

    const setup = await api.post("/api/setup", { email: "me@example.com", password: PASSWORD });
    expect(setup.status).toBe(201);
    expect(setup.json.otp_uri).toMatch("otpauth://totp/");
    expect(setup.json.qr_svg).toMatch("<svg");
    const secret = setup.json.secret.replaceAll(" ", "");

    expect((await api.get("/api/entries")).status).toBe(401); // an unconfirmed account cannot read anything

    expect((await api.post("/api/setup/confirm", { otp: "000000" })).status).toBe(currentOtp(secret) === "000000" ? 200 : 422);

    const confirmed = await api.post("/api/setup/confirm", { otp: currentOtp(secret) });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.recovery_codes).toHaveLength(8);

    const session = (await api.get("/api/session")).json;
    expect([session.state, session.user.email]).toEqual(["signed_in", "me@example.com"]);
    expect((await api.get("/api/entries")).status).toBe(200);
  });

  test("setup is closed once the journal has its owner", async () => {
    await createOwner();
    const api = await client();
    expect((await api.post("/api/setup", { email: "intruder@example.com", password: PASSWORD })).status).toBe(403);
    expect((await api.post("/api/setup/confirm", { otp: "123456" })).status).toBe(403);
    expect(await count("users")).toBe(1);
  });

  test("an abandoned setup can be started again", async () => {
    const api = await client();
    await api.post("/api/setup", { email: "first@example.com", password: PASSWORD });
    const second = await api.post("/api/setup", { email: "second@example.com", password: PASSWORD });
    expect(second.status).toBe(201);
    expect(await count("users")).toBe(1);
    expect((await api.post("/api/setup/confirm", { otp: currentOtp(second.json.secret.replaceAll(" ", "")) })).status).toBe(200);
    expect((await api.get("/api/session")).json.user.email).toBe("second@example.com");
  });

  test("a weak password is refused at setup", async () => {
    const api = await client();
    const response = await api.post("/api/setup", { email: "me@example.com", password: "short" });
    expect(response.status).toBe(422);
    expect(response.json.message).toMatch("too short");
  });

  test("signing in needs the password and the code", async () => {
    const owner = await createOwner();
    const api = await client();

    expect((await api.post("/api/session", { email: owner.user.email, password: "wrong password here" })).json.error).toBe("invalid_credentials");

    const passwordOnly = await api.post("/api/session", { email: owner.user.email, password: PASSWORD });
    expect(passwordOnly.status).toBe(401);
    expect(passwordOnly.json.error).toBe("otp_required");
    expect((await api.get("/api/entries")).status).toBe(401); // the password alone opens nothing

    const wrong = currentOtp(owner.secret) === "123456" ? "654321" : "123456";
    expect((await api.post("/api/session", { email: owner.user.email, password: PASSWORD, otp: wrong })).json.error).toBe("invalid_credentials");

    await api.signIn(owner);
    expect((await api.get("/api/entries")).status).toBe(200);

    await api.delete("/api/session");
    expect((await api.get("/api/entries")).status).toBe(401);
    expect(await count("sessions")).toBe(0); // signing out ends the session on the server too
  });

  test("a recovery code signs in once", async () => {
    const owner = await createOwner();
    const [code] = await generateRecoveryCodes(owner.user);
    const api = await client();

    expect((await api.post("/api/session", { email: owner.user.email, password: PASSWORD, recovery_code: code })).status).toBe(200);
    await api.delete("/api/session");
    expect((await api.post("/api/session", { email: owner.user.email, password: PASSWORD, recovery_code: code })).status).toBe(401);
  });

  test("repeated sign-in attempts are slowed down", async () => {
    const owner = await createOwner();
    const api = await client();
    let last = 0;
    for (let attempt = 0; attempt < 8; attempt += 1) last = (await api.post("/api/session", { email: owner.user.email, password: "nope nope nope" })).status;
    expect(last).toBe(401);

    // Even the right credentials wait once the limit is hit.
    const blocked = await api.post("/api/session", { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret) });
    expect(blocked.status).toBe(429);
    expect(blocked.json.error).toBe("slow_down");
  });

  test("every screen of the journal is behind the sign-in", async () => {
    await createOwner();
    const entry = await textEntry("private");
    const asset = await firstAsset(entry);
    const api = await client();

    for (const path of [
      "/api/entries",
      `/api/entries/${entry.id}`,
      `/api/entries/${entry.id}/runs`,
      "/api/search?q=private",
      "/api/export",
      "/api/status",
      `/api/inputs/${asset.id}/transcripts`,
      `/api/inputs/${asset.id}/media`,
      `/api/inputs/${asset.id}/media/link`,
    ]) {
      expect((await api.get(path)).status, path).toBe(401);
    }
    expect((await api.post("/api/entries", { inputs: [{ text: "x" }] })).status).toBe(401);
    expect((await api.post("/api/devices", { platform: "ios", push_token: "abc" })).status).toBe(401);
    expect((await api.delete("/api/devices", { body: { push_token: "abc" } })).status).toBe(401);
  });

  test("storage has no unauthenticated way in", async () => {
    await createOwner();
    const api = await client();
    const blob = { filename: "x.png", byte_size: 4, content_type: "image/png" };

    // Rails' own upload endpoints are gone, and ours needs a session.
    expect((await api.post("/rails/active_storage/direct_uploads", { blob })).status).toBe(404);
    expect((await api.post("/api/uploads", { blob })).status).toBe(401);
    // The two token-signed routes accept nothing but a token this server signed.
    const forged = await api.app.inject({ method: "PUT", url: "/api/uploads/not-a-real-token", headers: { "content-type": "image/png" }, payload: Buffer.from("data") });
    expect(forged.statusCode).toBe(404);
    expect((await api.get("/api/files/anything/x.png")).status).toBe(404);
    expect((await api.get("/rails/active_storage/blobs/redirect/anything/x.png")).status).toBe(404);
  });

  test("a request that changes something needs the CSRF token", async () => {
    const owner = await createOwner();
    const api = await client();
    const token = (await api.get("/api/session")).json.csrf_token;
    const credentials = () => ({ email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret) });

    const bare = await api.post("/api/session", credentials(), { csrf: false });
    expect(bare.status).toBe(403);
    expect(bare.json.error).toBe("csrf");

    const signedIn = await api.post("/api/session", credentials(), { csrf: false, headers: { "x-csrf-token": token } });
    expect(signedIn.status).toBe(200);
    const fresh = signedIn.json.csrf_token;
    expect(fresh).not.toBe(token); // signing in starts a new session

    expect((await api.post("/api/entries", { inputs: [{ text: "x" }] }, { csrf: false })).status).toBe(403);
    expect((await api.post("/api/entries", { inputs: [{ text: "x" }] }, { csrf: false, headers: { "x-csrf-token": token } })).status).toBe(403); // the old token is dead
    expect((await api.post("/api/entries", { inputs: [{ text: "x" }] }, { csrf: false, headers: { "x-csrf-token": fresh } })).status).toBe(201);
  });

  test("a change from another site's origin is refused even with the token", async () => {
    const owner = await createOwner();
    const api = await client();
    await api.signIn(owner);

    const foreign = await api.post("/api/entries", { inputs: [{ text: "x" }] }, { headers: { origin: "https://evil.example", host: "journal.example" } });
    expect(foreign.status).toBe(403);
    const own = await api.post("/api/entries", { inputs: [{ text: "x" }] }, { headers: { origin: "https://journal.example", host: "journal.example" } });
    expect(own.status).toBe(201);
  });
});

describe("the iPhone app's session", () => {
  test("signing in for a token returns it once, sets no cookie, and needs no CSRF token", async () => {
    const owner = await createOwner();
    const api = await client();

    const response = await api.app.inject({
      method: "POST",
      url: "/api/session",
      payload: { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret), session: "token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.cookies).toEqual([]);
    const { token, state } = response.json();
    expect(state).toBe("signed_in");
    expect(token).toMatch(/^[\w-]{40,}$/);

    api.bearer = token;
    expect((await api.get("/api/session")).json.user.email).toBe(owner.user.email);
    expect((await api.get("/api/session")).json.token).toBeUndefined(); // shown once
    expect((await api.post("/api/entries", { inputs: [{ text: "From the phone." }] })).status).toBe(201);
    expect((await api.post("/api/devices", { platform: "ios", push_token: "ExponentPushToken[abc]", name: "Natan's iPhone" })).status).toBe(201);
    expect((await api.post("/api/devices", { platform: "ios", push_token: "ExponentPushToken[abc]" })).status).toBe(201); // registering twice keeps one

    // Turning notifications off forgets this device, and only this one.
    expect((await api.post("/api/devices", { platform: "ios", push_token: "the-other-phone" })).status).toBe(201);
    const removed = await api.delete("/api/devices", { body: { push_token: "ExponentPushToken[abc]" } });
    expect([removed.status, removed.json]).toEqual([200, { removed: 1 }]);
    expect((await db().selectFrom("devices").select("push_token").execute()).map((row) => row.push_token)).toEqual(["the-other-phone"]);
    expect((await api.delete("/api/devices", { body: { push_token: "ExponentPushToken[abc]" } })).json).toEqual({ removed: 0 });
    expect((await api.delete("/api/devices", { body: {} })).status).toBe(400);
    expect((await api.app.inject({ method: "GET", url: "/api/entries", headers: { authorization: "Bearer not-the-token" } })).statusCode).toBe(401);

    // Signing out ends that token.
    expect((await api.delete("/api/session")).json.state).toBe("signed_out");
    expect((await api.get("/api/entries")).status).toBe(401);
  });

  test("only the hash of a session token is stored", async () => {
    const owner = await createOwner();
    const api = await client();
    const { token } = (await api.app.inject({ method: "POST", url: "/api/session", payload: { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret), session: "token" } })).json();

    const { db } = await import("../src/db");
    const [row] = await db().selectFrom("sessions").selectAll().execute();
    expect(row!.kind).toBe("token");
    expect(row!.token_digest).not.toContain(token);
    expect(row!.token_digest).toHaveLength(64);
  });

  test("a token session cannot be used as a cookie, nor a cookie session as a token", async () => {
    const owner = await createOwner();
    const web = await client();
    await web.signIn(owner);
    const cookieToken = web.cookies.get("_second_self_session")!;
    expect((await web.app.inject({ method: "GET", url: "/api/entries", headers: { authorization: `Bearer ${cookieToken}` } })).statusCode).toBe(401);

    const { token } = (await web.app.inject({ method: "POST", url: "/api/session", payload: { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret, Date.now() + 30_000), session: "token" } })).json();
    expect((await web.app.inject({ method: "GET", url: "/api/entries", headers: { cookie: `_second_self_session=${token}` } })).statusCode).toBe(401);
  });

  test("a session lasts while it is used, lapses when it is not, and lapsed ones are swept away", async () => {
    const { db } = await import("../src/db");
    const owner = await createOwner();
    const api = await client();
    await api.signIn(owner);
    const session = () => db().selectFrom("sessions").selectAll().executeTakeFirstOrThrow();
    const days = (date: Date) => (date.getTime() - Date.now()) / 86_400_000;
    expect(days((await session()).expires_at)).toBeCloseTo(30, 1);

    // Used again a while later, with twenty days left: the clock starts over.
    await db().updateTable("sessions").set({ last_seen_at: new Date(Date.now() - 3_600_000), expires_at: new Date(Date.now() + 20 * 86_400_000) }).execute();
    expect((await api.get("/api/entries")).status).toBe(200);
    expect(days((await session()).expires_at)).toBeCloseTo(30, 1);

    // Left alone past its expiry: it no longer opens anything.
    await db().updateTable("sessions").set({ expires_at: new Date(Date.now() - 1000) }).execute();
    expect((await api.get("/api/entries")).status).toBe(401);

    // The next sign-in clears it out.
    const again = await client();
    await again.post("/api/session", { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret, Date.now() + 30_000) });
    expect(await count("sessions")).toBe(1);
  });

  test("a change with no body is still accepted, and malformed JSON is a plain 400", async () => {
    const owner = await createOwner();
    const api = await client();
    await api.signIn(owner);
    const entry = await textEntry("To be archived.");
    const headers = { cookie: [...api.cookies].map(([name, value]) => `${name}=${value}`).join("; "), "x-csrf-token": api.csrfToken, "content-type": "application/json" };

    expect((await api.app.inject({ method: "POST", url: `/api/entries/${entry.id}/archive`, headers })).statusCode).toBe(200);
    const broken = await api.app.inject({ method: "POST", url: "/api/entries", headers, payload: '{"inputs": [' });
    expect([broken.statusCode, broken.json().error]).toEqual([400, "invalid"]);
  });

  test("setup works without cookies, by setup_id", async () => {
    const api = await client();
    const inject = (url: string, payload: object) => api.app.inject({ method: "POST", url, payload });

    const setup = await inject("/api/setup", { email: "me@example.com", password: PASSWORD, session: "token" });
    expect(setup.statusCode).toBe(201);
    expect(setup.cookies).toEqual([]);
    const { secret, setup_id } = setup.json();

    // Without the setup_id (and with no cookie) there is nothing to confirm.
    expect((await inject("/api/setup/confirm", { otp: currentOtp(secret.replaceAll(" ", "")), session: "token" })).statusCode).toBe(422);
    expect((await inject("/api/setup/confirm", { otp: currentOtp(secret.replaceAll(" ", "")), setup_id: "forged", session: "token" })).statusCode).toBe(422);

    const confirmed = await inject("/api/setup/confirm", { otp: currentOtp(secret.replaceAll(" ", "")), setup_id, session: "token" });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.cookies).toEqual([]);
    expect(confirmed.json().recovery_codes).toHaveLength(8);

    api.bearer = confirmed.json().token;
    expect((await api.get("/api/session")).json.state).toBe("signed_in");
  });

  test("in production the account cannot be created without the server's setup token", async () => {
    const { resetConfig } = await import("../src/config");
    const api = await client();
    const previous = { ...process.env };
    try {
      process.env.NODE_ENV = "production";
      process.env.SECRET_KEY_BASE = "x".repeat(64);
      process.env.DATABASE_URL = (await import("../src/config")).config().databaseUrl;
      resetConfig();
      const locked = await api.post("/api/setup", { email: "me@example.com", password: PASSWORD });
      expect([locked.status, locked.json.error]).toEqual([403, "setup_locked"]);

      process.env.SETUP_TOKEN = "let-me-in";
      resetConfig();
      expect((await api.get("/api/session")).json.setup_token_required).toBe(true);
      const wrong = await api.post("/api/setup", { email: "me@example.com", password: PASSWORD, setup_token: "nope" });
      expect([wrong.status, wrong.json.error]).toEqual([403, "setup_token"]);
      expect((await api.post("/api/setup", { email: "me@example.com", password: PASSWORD, setup_token: "let-me-in" })).status).toBe(201);
    } finally {
      process.env = previous;
      resetConfig();
    }
  });
});

// The router decodes percent-encoding before it matches a route, so "/%61pi/entries"
// is "/api/entries" to it. The sign-in and CSRF checks must go by the route that
// matched, never by how the address was spelled.
describe("an API route reached by another spelling of its address", () => {
  const SPELLINGS = ["/%61pi/entries", "/a%70i/entries", "/ap%69/entries", "/%61%70%69/entries", "/%61pi/export", "/%61pi/status", "/%61pi/search?q=walk", "/%61pi/suggestions", "/%61pi/memories"];

  test("still needs a sign-in", async () => {
    await createOwner();
    await textEntry("Walked by the river.");
    const api = await client();

    for (const url of SPELLINGS) expect([url, (await api.get(url)).status]).toEqual([url, 401]);

    const write = await api.post("/%61pi/entries", { inputs: [{ kind: "text", text: "From a stranger." }] });
    expect(write.status).toBe(401);
    expect(await count("entries")).toBe(1);
  });

  test("still needs the CSRF token on a change", async () => {
    const owner = await createOwner();
    const api = await client();
    await api.signIn(owner);

    const forged = await api.post("/%61pi/entries", { inputs: [{ kind: "text", text: "From another site." }] }, { csrf: false });
    expect([forged.status, forged.json.error]).toEqual([403, "csrf"]);
    expect(await count("entries")).toBe(0);

    // Signed in and with the token, the odd spelling works like the plain one.
    expect((await api.get("/%61pi/entries")).status).toBe(200);
  });

  test("every way in is covered: HEAD, an address that matches no route, a signed link", async () => {
    await createOwner();
    const api = await client();
    const head = await api.app.inject({ method: "HEAD", url: "/%61pi/entries" });
    expect(head.statusCode).toBe(401);
    expect((await api.get("/api/nothing")).status).toBe(401);
    expect((await api.get("/api/nothing.txt")).status).toBe(401);
    // A signed link needs no session under either spelling, and a bad one is simply not found.
    expect((await api.get("/api/files/not-a-token")).status).toBe(404);
    expect((await api.get("/%61pi/files/not-a-token")).status).toBe(404);
  });
});
