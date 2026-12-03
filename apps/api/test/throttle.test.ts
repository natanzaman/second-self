import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { Throttle } from "../src/auth/throttle";
import { currentOtp } from "../src/auth/users";
import { loadConfig, resetConfig } from "../src/config";
import { db } from "../src/db";
import { buildApp } from "../src/http/app";
import { PASSWORD, app, createOwner, type Owner } from "./support/helpers";

// Sign-in throttling: a strict limit per address, where the address is the one
// the proxy saw and not one the caller wrote, and a limit on failures from
// everywhere that never keeps the owner out.

const WRONG = { password: "a wrong password guess" };

function signIn(server: FastifyInstance, body: object, from: { remote?: string; forwarded?: string } = {}) {
  return server.inject({
    method: "POST",
    url: "/api/session",
    remoteAddress: from.remote ?? "127.0.0.1",
    headers: from.forwarded ? { "x-forwarded-for": from.forwarded } : {},
    payload: { session: "token", ...body },
  });
}

async function freshOtp(owner: Owner): Promise<string> {
  await db().updateTable("users").set({ otp_last_used_step: null }).where("id", "=", owner.user.id).execute();
  return currentOtp(owner.secret);
}

describe("the throttle's memory", () => {
  test("forgets keys whose window has passed", () => {
    let now = 0;
    const throttle = new Throttle(2, 1000, { maxKeys: 100, now: () => now });
    for (let key = 0; key < 50; key += 1) throttle.allow(`10.0.0.${key}`);
    expect(throttle.size).toBe(50);
    now = 5000;
    throttle.allow("192.0.2.1");
    expect(throttle.size).toBe(1);
  });

  test("never holds more than its cap of keys, dropping the longest unused", () => {
    let now = 0;
    const throttle = new Throttle(2, 60_000, { maxKeys: 10, now: () => now });
    for (let key = 0; key < 25; key += 1) {
      now += 1;
      throttle.allow(`key-${key}`);
    }
    expect(throttle.size).toBe(10);
    // The newest key is still remembered and still limited.
    expect(throttle.allow("key-24")).toBe(true);
    expect(throttle.allow("key-24")).toBe(false);
  });

  test("keeps no more than twice its limit of hits per key", () => {
    const throttle = new Throttle(3, 60_000);
    for (let i = 0; i < 1000; i += 1) throttle.record("everyone");
    expect(throttle.full("everyone")).toBe(true);
    expect(throttle.hitsHeld("everyone")).toBe(6);
  });

  test("a reserved hit taken back leaves the count as it was", () => {
    const throttle = new Throttle(3, 60_000);
    for (let i = 0; i < 3; i += 1) throttle.record("everyone");
    const hit = throttle.reserve("everyone");
    expect(hit.full).toBe(true);
    hit.release();
    expect(throttle.full("everyone")).toBe(true);
    expect(throttle.hitsHeld("everyone")).toBe(3);
  });

  test("a refused attempt still counts as a full window, not a new hit", () => {
    let now = 0;
    const throttle = new Throttle(2, 1000, { now: () => now });
    expect(throttle.allow("a")).toBe(true);
    expect(throttle.allow("a")).toBe(true);
    expect(throttle.allow("a")).toBe(false);
    now = 1001;
    expect(throttle.allow("a")).toBe(true);
  });
});

describe("the caller's address", () => {
  let proxied: FastifyInstance | null = null;
  afterEach(async () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    resetConfig();
    await proxied?.close();
    proxied = null;
  });

  async function behindProxy(hops: string): Promise<FastifyInstance> {
    process.env.TRUSTED_PROXY_HOPS = hops;
    resetConfig();
    proxied = await buildApp();
    return proxied;
  }

  test("behind the proxy, is the one the proxy saw, not one the caller wrote", async () => {
    const owner = await createOwner();
    const server = await behindProxy("3");
    // The client wrote its own leftmost entry; Cloudflare appended the address it
    // saw (198.51.100.7), and two hops of Render's own appended theirs.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await signIn(server, { email: owner.user.email, ...WRONG }, { remote: "10.1.0.3", forwarded: `203.0.113.${attempt}, 198.51.100.7, 172.70.0.1, 10.1.0.2` });
      expect(response.statusCode).toBe(401);
    }
    const spoofed = await signIn(server, { email: owner.user.email, ...WRONG }, { remote: "10.1.0.3", forwarded: "203.0.113.99, 198.51.100.7, 172.70.0.1, 10.1.0.2" });
    expect(spoofed.statusCode).toBe(429);

    // Someone else, through the same proxies, is not held back by it.
    const other = await signIn(server, { email: owner.user.email, password: PASSWORD, otp: await freshOtp(owner) }, { remote: "10.1.0.3", forwarded: "198.51.100.8, 172.70.0.1, 10.1.0.2" });
    expect(other.statusCode).toBe(200);
  });

  test("the hop count is a setting, defaulting to Render's in production and to none elsewhere", () => {
    expect(loadConfig({ NODE_ENV: "production", SECRET_KEY_BASE: "x", DATABASE_URL: "postgres:///x" }).trustedProxyHops).toBe(3);
    expect(loadConfig({ NODE_ENV: "development" }).trustedProxyHops).toBe(0);
    expect(loadConfig({ NODE_ENV: "production", SECRET_KEY_BASE: "x", DATABASE_URL: "postgres:///x", TRUSTED_PROXY_HOPS: "2" }).trustedProxyHops).toBe(2);
    expect(() => loadConfig({ NODE_ENV: "development", TRUSTED_PROXY_HOPS: "many" })).toThrow(/TRUSTED_PROXY_HOPS/);
  });

  test("with no proxy, X-Forwarded-For is ignored", async () => {
    const owner = await createOwner();
    const server = await app();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await signIn(server, { email: owner.user.email, ...WRONG }, { forwarded: `203.0.113.${attempt}` });
    }
    expect((await signIn(server, { email: owner.user.email, ...WRONG }, { forwarded: "203.0.113.200" })).statusCode).toBe(429);
  });
});

describe("guessing from everywhere", () => {
  /** Wrong guesses from many addresses, a few each, under every per-address limit. */
  async function flood(server: FastifyInstance, owner: Owner, guesses: number) {
    for (let guess = 0; guess < guesses; guess += 1) {
      await signIn(server, { email: owner.user.email, ...WRONG }, { remote: `198.51.100.${Math.floor(guess / 4)}` });
    }
  }

  test("never keeps the owner out: the password and the code together still sign in", async () => {
    const owner = await createOwner();
    const server = await app();
    await flood(server, owner, 200);

    const owners = await signIn(server, { email: owner.user.email, password: PASSWORD, otp: await freshOtp(owner) }, { remote: "192.0.2.10" });
    expect(owners.statusCode).toBe(200);
  });

  test("once it has gone on long enough, every failure gets the same reply, so the password alone is never confirmed", async () => {
    const owner = await createOwner();
    const server = await app();
    await flood(server, owner, 200);
    const from = { remote: "192.0.2.20" };

    const wrongPassword = await signIn(server, { email: owner.user.email, ...WRONG }, from);
    const rightPasswordNoCode = await signIn(server, { email: owner.user.email, password: PASSWORD }, from);
    const wrongCode = currentOtp(owner.secret) === "123456" ? "654321" : "123456";
    const rightPasswordWrongCode = await signIn(server, { email: owner.user.email, password: PASSWORD, otp: wrongCode }, from);
    const noSuchAccount = await signIn(server, { email: "nobody@example.com", ...WRONG }, from);

    const replies = [wrongPassword, rightPasswordNoCode, rightPasswordWrongCode, noSuchAccount].map((response) => [response.statusCode, response.json()]);
    expect(new Set(replies.map((reply) => JSON.stringify(reply))).size).toBe(1);
    expect(replies[0]![0]).toBe(429);
    expect(replies[0]![1].error).toBe("guarded");
  });

  test("before that, a right password still asks for the code", async () => {
    const owner = await createOwner();
    const server = await app();
    await flood(server, owner, 10);
    const response = await signIn(server, { email: owner.user.email, password: PASSWORD }, { remote: "192.0.2.30" });
    expect(response.json().error).toBe("otp_required");
  });

  test("only failures count: the owner signing in many times never trips it", async () => {
    const owner = await createOwner();
    const server = await app();
    for (let time = 0; time < 40; time += 1) {
      const response = await signIn(server, { email: owner.user.email, password: PASSWORD, otp: await freshOtp(owner) }, { remote: `192.0.2.${time}` });
      expect(response.statusCode).toBe(200);
    }
    expect((await signIn(server, { email: owner.user.email, password: PASSWORD }, { remote: "192.0.2.99" })).json().error).toBe("otp_required");
  });

  test("attempts at once cannot all slip under the limit: each is counted before it is checked", async () => {
    const owner = await createOwner();
    const server = await app();
    await flood(server, owner, 25);
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, n) => signIn(server, { email: owner.user.email, password: PASSWORD }, { remote: `203.0.113.${n}` })),
    );
    const verdicts = replies.map((reply) => reply.json().error);
    // 25 failures counted, so 5 more get a real answer and the rest the guarded one.
    expect(verdicts.filter((error) => error === "otp_required")).toHaveLength(5);
    expect(verdicts.filter((error) => error === "guarded")).toHaveLength(15);
  });

  test("a success does not count, even when it was reserved up front, and does not wear failures off", async () => {
    const owner = await createOwner();
    const server = await app();
    await flood(server, owner, 29);
    for (const n of [0, 1, 2]) {
      const reply = await signIn(server, { email: owner.user.email, password: PASSWORD, otp: await freshOtp(owner) }, { remote: `192.0.2.${n}` });
      expect(reply.statusCode).toBe(200);
    }
    expect((await signIn(server, { email: owner.user.email, password: PASSWORD }, { remote: "192.0.2.99" })).json().error).toBe("otp_required");
  });
});
