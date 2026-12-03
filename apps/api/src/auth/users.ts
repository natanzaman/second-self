import bcrypt from "bcryptjs";
import { sql } from "kysely";
import { generateSecret, generateSync, generateURI } from "otplib";
import { randomInt } from "node:crypto";
import { config } from "../config";
import { decrypt, encrypt, safeEqual } from "../crypto";
import { db, json, type Db } from "../db";
import type { User } from "../db/schema";
import { invalid } from "../errors";

// The one person this journal belongs to.

export const ISSUER = "Second Self";
export const RECOVERY_CODE_COUNT = 8;
const OTP_PERIOD = 30;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function cost(kind: "password" | "recovery"): number {
  if (config().env === "test") return 4;
  return kind === "password" ? 12 : 10;
}

/** The owner: the first account that finished setting up its second factor. */
export async function findOwner(conn: Db = db()): Promise<User | null> {
  return (await conn.selectFrom("users").selectAll().where("otp_confirmed_at", "is not", null).orderBy("id").executeTakeFirst()) ?? null;
}

export async function findUser(id: number, conn: Db = db()): Promise<User | null> {
  return (await conn.selectFrom("users").selectAll().where("id", "=", id).executeTakeFirst()) ?? null;
}

export async function findUserByEmail(email: string, conn: Db = db()): Promise<User | null> {
  const normalised = String(email ?? "").trim().toLowerCase();
  return (await conn.selectFrom("users").selectAll().where(sql<boolean>`lower(email) = ${normalised}`).executeTakeFirst()) ?? null;
}

export async function createUser(email: string, password: string, conn: Db = db()): Promise<User> {
  const normalised = String(email ?? "").trim().toLowerCase();
  if (!EMAIL.test(normalised)) throw invalid("Email is invalid");
  checkPassword(password);

  return conn
    .insertInto("users")
    .values({ email: normalised, password_digest: await bcrypt.hash(password, cost("password")), recovery_code_digests: json([]) })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Refuses a password too weak to keep. */
export function checkPassword(password: string): void {
  if (String(password ?? "").length < 12) throw invalid("Password is too short (minimum is 12 characters)");
}

export async function setPassword(user: User, password: string, conn: Db = db()): Promise<void> {
  checkPassword(password);
  await conn
    .updateTable("users")
    .set({ password_digest: await bcrypt.hash(password, cost("password")), updated_at: new Date() })
    .where("id", "=", user.id)
    .execute();
}

export async function authenticate(user: User, password: string): Promise<boolean> {
  return bcrypt.compare(String(password ?? ""), user.password_digest);
}

export function secondFactorConfirmed(user: User): boolean {
  return user.otp_confirmed_at !== null;
}

/** The plain second-factor secret, or null if this server cannot read it. */
export function otpSecret(user: User): string | null {
  return decrypt(user.otp_secret);
}

/** Issues a new second-factor secret and returns it. The account is unconfirmed until a code is verified. */
export async function startSecondFactor(user: User, conn: Db = db()): Promise<string> {
  const secret = generateSecret();
  await conn
    .updateTable("users")
    .set({ otp_secret: encrypt(secret), otp_confirmed_at: null, otp_last_used_step: null, updated_at: new Date() })
    .where("id", "=", user.id)
    .execute();
  return secret;
}

export function provisioningUri(email: string, secret: string): string {
  return generateURI({ issuer: ISSUER, label: email, secret });
}

export function currentOtp(secret: string, at: number = Date.now()): string {
  return generateSync({ secret, epoch: Math.floor(at / 1000) });
}

/**
 * Accepts the current code or the one either side of it, and never the same
 * time step twice, so a code read over a shoulder cannot be replayed.
 */
export async function verifyOtp(user: User, code: unknown, conn: Db = db()): Promise<boolean> {
  const digits = String(code ?? "").replace(/\s/g, "");
  const secret = otpSecret(user);
  if (!secret || !/^\d{6}$/.test(digits)) return false;

  // Read the last used step fresh, so two requests cannot both spend one code.
  const fresh = await conn.selectFrom("users").select("otp_last_used_step").where("id", "=", user.id).executeTakeFirst();
  const last = fresh?.otp_last_used_step ?? null;
  const now = Math.floor(Date.now() / 1000 / OTP_PERIOD);

  for (const step of [now, now - 1, now + 1]) {
    if (last !== null && step <= last) continue;
    if (!safeEqual(generateSync({ secret, epoch: step * OTP_PERIOD }), digits)) continue;

    await conn.updateTable("users").set({ otp_last_used_step: step, updated_at: new Date() }).where("id", "=", user.id).execute();
    return true;
  }
  return false;
}

export async function confirmSecondFactor(user: User, conn: Db = db()): Promise<void> {
  await conn.updateTable("users").set({ otp_confirmed_at: new Date(), updated_at: new Date() }).where("id", "=", user.id).execute();
}

/** Returns the plain codes once; only their digests are stored. */
export async function generateRecoveryCodes(user: User, conn: Db = db()): Promise<string[]> {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const part = () => Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join("");
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => `${part()}-${part()}`);
  const digests = await Promise.all(codes.map((code) => bcrypt.hash(code, cost("recovery"))));
  await conn.updateTable("users").set({ recovery_code_digests: json(digests), updated_at: new Date() }).where("id", "=", user.id).execute();
  return codes;
}

export async function consumeRecoveryCode(user: User, code: unknown, conn: Db = db()): Promise<boolean> {
  const candidate = String(code ?? "").trim().toLowerCase();
  if (!candidate) return false;

  const fresh = await findUser(user.id, conn);
  const digests = fresh?.recovery_code_digests ?? [];
  for (const digest of digests) {
    if (!(await bcrypt.compare(candidate, digest))) continue;

    const remaining = digests.filter((other) => other !== digest);
    await conn.updateTable("users").set({ recovery_code_digests: json(remaining), updated_at: new Date() }).where("id", "=", user.id).execute();
    return true;
  }
  return false;
}
