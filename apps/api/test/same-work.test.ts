import bcrypt from "bcryptjs";
import pg from "pg";
import { afterEach, describe, expect, test, vi } from "vitest";
import { currentOtp, generateRecoveryCodes } from "../src/auth/users";
import { db } from "../src/db";
import { Client, PASSWORD, app, client, createOwner, type Owner } from "./support/helpers";

// A reply that is the same whichever secret was wrong must also take the same
// work, or its timing says what the body does not: whether the password was
// right. These count the slow steps (bcrypt) and the database queries a
// request makes, which is what its time is made of.

afterEach(() => vi.restoreAllMocks());

async function work<T>(run: () => Promise<T>): Promise<{ result: T; hashes: number; queries: number }> {
  const hashes = vi.spyOn(bcrypt, "compare");
  const queries = vi.spyOn(pg.Client.prototype, "query");
  try {
    const result = await run();
    return { result, hashes: hashes.mock.calls.length, queries: queries.mock.calls.length };
  } finally {
    hashes.mockRestore();
    queries.mockRestore();
  }
}

const signIn = async (body: object, from: string) =>
  (await app()).inject({ method: "POST", url: "/api/session", remoteAddress: from, payload: { session: "token", ...body } });

function wrongCodeFor(owner: Owner): string {
  return currentOtp(owner.secret) === "123456" ? "654321" : "123456";
}

describe("signing in takes the same work whether the password was right", () => {
  test("with a recovery code", async () => {
    const owner = await createOwner();
    await generateRecoveryCodes(owner.user);
    const wrong = await work(() => signIn({ email: owner.user.email, password: "not the password", recovery_code: "aaaaa-bbbbb" }, "192.0.2.1"));
    const right = await work(() => signIn({ email: owner.user.email, password: PASSWORD, recovery_code: "aaaaa-bbbbb" }, "192.0.2.2"));
    expect(wrong.result.statusCode).toBe(401);
    expect(right.result.statusCode).toBe(401);
    expect(right.result.body).toBe(wrong.result.body);
    expect([right.hashes, right.queries]).toEqual([wrong.hashes, wrong.queries]);
  });

  test("with an app code", async () => {
    const owner = await createOwner();
    const wrong = await work(() => signIn({ email: owner.user.email, password: "not the password", otp: wrongCodeFor(owner) }, "192.0.2.1"));
    const right = await work(() => signIn({ email: owner.user.email, password: PASSWORD, otp: wrongCodeFor(owner) }, "192.0.2.2"));
    expect([right.result.statusCode, right.result.body]).toEqual([wrong.result.statusCode, wrong.result.body]);
    expect([right.hashes, right.queries]).toEqual([wrong.hashes, wrong.queries]);
  });

  test("for an email that is not the owner's, too", async () => {
    const owner = await createOwner();
    await generateRecoveryCodes(owner.user);
    const stranger = await work(() => signIn({ email: "nobody@example.com", password: "not the password", recovery_code: "aaaaa-bbbbb" }, "192.0.2.1"));
    const owners = await work(() => signIn({ email: owner.user.email, password: "not the password", recovery_code: "aaaaa-bbbbb" }, "192.0.2.2"));
    expect(stranger.result.body).toBe(owners.result.body);
    expect([stranger.hashes, stranger.queries]).toEqual([owners.hashes, owners.queries]);
  });

  test("however many recovery codes are left", async () => {
    const owner = await createOwner();
    const codes = await generateRecoveryCodes(owner.user);
    const full = await work(() => signIn({ email: owner.user.email, password: "not the password", recovery_code: "aaaaa-bbbbb" }, "192.0.2.1"));
    await db().updateTable("users").set({ recovery_code_digests: JSON.stringify((await db().selectFrom("users").select("recovery_code_digests").executeTakeFirstOrThrow()).recovery_code_digests.slice(0, 2)) as never }).execute();
    const few = await work(() => signIn({ email: owner.user.email, password: "not the password", recovery_code: codes[7] }, "192.0.2.2"));
    expect(few.hashes).toBe(full.hashes);
  });

  test("a right code with a wrong password is neither spent nor recorded", async () => {
    const owner = await createOwner();
    const [recovery] = await generateRecoveryCodes(owner.user);
    const code = currentOtp(owner.secret);
    expect((await signIn({ email: owner.user.email, password: "not the password", otp: code, recovery_code: recovery }, "192.0.2.1")).statusCode).toBe(401);
    expect((await signIn({ email: owner.user.email, password: PASSWORD, recovery_code: recovery }, "192.0.2.2")).statusCode).toBe(200);
    expect((await signIn({ email: owner.user.email, password: PASSWORD, otp: code }, "192.0.2.3")).statusCode).toBe(200);
  });
});

describe("the account's secret checks take the same work whether the password was right", () => {
  async function signedIn(owner: Owner): Promise<Client> {
    const api = await client();
    await api.signIn(owner);
    return api;
  }

  test("changing the password, with a recovery code", async () => {
    const owner = await createOwner();
    await generateRecoveryCodes(owner.user);
    const api = await signedIn(owner);
    const body = (current: string) => ({ current_password: current, new_password: "a brand new password for the journal", recovery_code: "aaaaa-bbbbb" });
    const wrong = await work(() => api.post("/api/account/password", body("not the password")));
    const right = await work(() => api.post("/api/account/password", body(PASSWORD)));
    expect([right.result.status, right.result.json]).toEqual([wrong.result.status, wrong.result.json]);
    expect([right.hashes, right.queries]).toEqual([wrong.hashes, wrong.queries]);
  });

  test("changing the password, with an app code", async () => {
    const owner = await createOwner();
    const api = await signedIn(owner);
    const body = (current: string) => ({ current_password: current, new_password: "a brand new password for the journal", otp: wrongCodeFor(owner) });
    const wrong = await work(() => api.post("/api/account/password", body("not the password")));
    const right = await work(() => api.post("/api/account/password", body(PASSWORD)));
    expect([right.hashes, right.queries]).toEqual([wrong.hashes, wrong.queries]);
  });

  test("a right code with a wrong current password is not spent", async () => {
    const owner = await createOwner();
    const [recovery] = await generateRecoveryCodes(owner.user);
    const api = await signedIn(owner);
    await db().updateTable("users").set({ otp_last_used_step: null }).execute();
    expect((await api.post("/api/account/password", { current_password: "not the password", new_password: "a brand new password for the journal", recovery_code: recovery })).status).toBe(401);
    expect((await api.post("/api/account/password", { current_password: PASSWORD, new_password: "a brand new password for the journal", recovery_code: recovery })).status).toBe(200);
  });

  test("new recovery codes check every stored code the same way however many are left", async () => {
    const owner = await createOwner();
    await generateRecoveryCodes(owner.user);
    const api = await signedIn(owner);
    const full = await work(() => api.delete("/api/account/sessions", { body: { recovery_code: "aaaaa-bbbbb" } }));
    await db().updateTable("users").set({ recovery_code_digests: JSON.stringify([]) as never }).execute();
    const none = await work(() => api.delete("/api/account/sessions", { body: { recovery_code: "aaaaa-bbbbb" } }));
    expect(full.result.status).toBe(401);
    expect(none.hashes).toBe(full.hashes);
  });
});
