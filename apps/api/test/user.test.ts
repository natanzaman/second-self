import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, test } from "vitest";
import { authenticate, consumeRecoveryCode, createUser, currentOtp, findUser, findUserByEmail, generateRecoveryCodes, otpSecret, startSecondFactor, verifyOtp } from "../src/auth/users";
import { db } from "../src/db";
import type { User } from "../src/db/schema";

describe("the owner", () => {
  let user: User;
  let secret: string;

  beforeEach(async () => {
    const created = await createUser(" Owner@Example.com ", "correct horse battery");
    secret = await startSecondFactor(created);
    user = (await findUser(created.id))!;
  });

  test("email is normalised and found case-insensitively", async () => {
    expect(user.email).toBe("owner@example.com");
    expect((await findUserByEmail("OWNER@example.com"))!.id).toBe(user.id);
  });

  test("a short password is refused", async () => {
    await expect(createUser("a@example.com", "short")).rejects.toThrow(/too short/);
    await expect(createUser("not an email", "long enough password")).rejects.toThrow(/Email is invalid/);
  });

  test("the current code verifies once and cannot be replayed", async () => {
    const code = currentOtp(secret);
    expect(await verifyOtp(user, code)).toBe(true);
    expect(await verifyOtp(user, code)).toBe(false); // a used code must not work twice
  });

  test("the code either side of now is accepted, and nothing further out", async () => {
    expect(await verifyOtp(user, currentOtp(secret, Date.now() - 90_000))).toBe(false);
    expect(await verifyOtp(user, currentOtp(secret, Date.now() + 90_000))).toBe(false);
    expect(await verifyOtp(user, currentOtp(secret, Date.now() - 30_000))).toBe(true);
    expect(await verifyOtp(user, currentOtp(secret, Date.now() + 30_000))).toBe(true);
    // Once a later step has been used, an earlier one is spent too.
    expect(await verifyOtp(user, currentOtp(secret))).toBe(false);
  });

  test("a wrong or malformed code is refused", async () => {
    expect(await verifyOtp(user, "000000")).toBe(currentOtp(secret) === "000000");
    expect(await verifyOtp(user, "abc")).toBe(false);
    expect(await verifyOtp(user, null)).toBe(false);
  });

  test("the secret is encrypted at rest", async () => {
    const stored = await db().selectFrom("users").select("otp_secret").where("id", "=", user.id).executeTakeFirstOrThrow();
    expect(stored.otp_secret).not.toContain(secret);
    expect(otpSecret(user)).toBe(secret);
  });

  test("a recovery code works exactly once", async () => {
    const codes = await generateRecoveryCodes(user);
    expect(codes).toHaveLength(8);
    expect(await consumeRecoveryCode(user, codes[0]!.toUpperCase())).toBe(true);
    expect(await consumeRecoveryCode(user, codes[0])).toBe(false);
    expect((await findUser(user.id))!.recovery_code_digests).toHaveLength(7);
  });

  test("a password hash written by the Rails app still signs in", async () => {
    // Rails' has_secure_password stores bcrypt with the $2a$ prefix.
    const railsDigest = (await bcrypt.hash("a password from before", 4)).replace(/^\$2b\$/, "$2a$");
    await db().updateTable("users").set({ password_digest: railsDigest }).where("id", "=", user.id).execute();
    const adopted = (await findUser(user.id))!;
    expect(await authenticate(adopted, "a password from before")).toBe(true);
    expect(await authenticate(adopted, "something else")).toBe(false);
  });

  test("a second-factor secret this server did not encrypt is unreadable, not a crash", async () => {
    await db().updateTable("users").set({ otp_secret: '{"p":"abc","h":{"iv":"x","at":"y"}}' }).where("id", "=", user.id).execute();
    const adopted = (await findUser(user.id))!;
    expect(otpSecret(adopted)).toBeNull();
    expect(await verifyOtp(adopted, "123456")).toBe(false);
  });
});
