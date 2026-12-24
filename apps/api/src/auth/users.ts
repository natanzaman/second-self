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
  const secret = otpSecret(user);
  if (!secret) return false;
  // Read the last used step fresh; spending it is conditional, so two requests cannot both spend one code.
  const fresh = await conn.selectFrom("users").select("otp_last_used_step").where("id", "=", user.id).executeTakeFirst();
  const step = otpStep(secret, fresh?.otp_last_used_step ?? null, code);
  return step !== null && spendOtpStep(user.id, step, conn);
}

/** The time step a code belongs to, if it is right and not yet used. Records nothing, and tries all three steps every time. */
function otpStep(secret: string, lastUsed: number | null, code: unknown): number | null {
  const digits = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(digits)) return null;
  const now = Math.floor(Date.now() / 1000 / OTP_PERIOD);
  let found: number | null = null;
  for (const step of [now, now - 1, now + 1]) {
    const right = safeEqual(generateSync({ secret, epoch: step * OTP_PERIOD }), digits);
    if (right && found === null && (lastUsed === null || step > lastUsed)) found = step;
  }
  return found;
}

/** Marks a time step used, unless that step or a later one was used first. */
async function spendOtpStep(userId: number, step: number, conn: Db): Promise<boolean> {
  const result = await conn
    .updateTable("users")
    .set({ otp_last_used_step: step, updated_at: new Date() })
    .where("id", "=", userId)
    .where((eb) => eb.or([eb("otp_last_used_step", "is", null), eb("otp_last_used_step", "<", step)]))
    .executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

// Checks made where there is nothing real to compare with (no such account, no
// codes left) compare against these instead, at the same cost, so the time a
// check takes never depends on what is stored or on whether the password was right.
const fillers = new Map<string, Promise<string>>();
function filler(kind: "password" | "recovery"): Promise<string> {
  const key = `${kind}:${cost(kind)}`;
  if (!fillers.has(key)) fillers.set(key, bcrypt.hash(generateSecret(), cost(kind)));
  return fillers.get(key)!;
}
let fillerOtpSecret: string | null = null;

/** The stored digest a recovery code matches, comparing against every one (and fillers up to the full count) with no early exit. */
async function matchRecoveryCode(digests: string[], candidate: string): Promise<string | null> {
  const padding = Math.max(0, RECOVERY_CODE_COUNT - digests.length);
  const all = [...digests, ...(padding > 0 ? Array<string>(padding).fill(await filler("recovery")) : [])];
  let found: string | null = null;
  for (const [index, digest] of all.entries()) {
    const right = await bcrypt.compare(candidate, digest);
    if (right && found === null && index < digests.length) found = digest;
  }
  return found;
}

/** Removes a recovery code, unless the codes changed since they were read (another request spent one, or new ones were made). */
async function spendRecoveryCode(userId: number, digest: string, read: string[], conn: Db): Promise<boolean> {
  const result = await conn
    .updateTable("users")
    .set({ recovery_code_digests: json(read.filter((other) => other !== digest)), updated_at: new Date() })
    .where("id", "=", userId)
    .where(sql<boolean>`recovery_code_digests = ${json(read)}::jsonb`)
    .executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

export interface Secrets {
  /** Checked when given; leave undefined when the check asks for no password. */
  password?: string;
  otp?: string;
  recovery_code?: string;
}

export interface Verdict {
  /** True when no password was asked for. */
  passwordRight: boolean;
  /** Whether an app code or a recovery code was sent at all. */
  codeGiven: boolean;
  /** Everything asked for was right, and the code is now spent. */
  ok: boolean;
}

/**
 * Checks a password and a second factor for an account, doing the same work
 * whether the password was right or wrong, whether the account exists, and
 * however many recovery codes are left: the work depends only on which
 * secrets were sent. Every code sent is checked; a code is spent only when
 * everything is right (an app code before a recovery code). `allowAppCode` is
 * asked, once the password is right, whether an app code may count.
 */
export async function checkCredentials(userId: number | null, secrets: Secrets, conn: Db = db(), allowAppCode: () => boolean = () => true): Promise<Verdict> {
  const found = (await conn.selectFrom("users").selectAll().where("id", "=", userId ?? -1).executeTakeFirst()) ?? null;
  const user = found && secondFactorConfirmed(found) ? found : null;

  let passwordRight = true;
  if (secrets.password !== undefined) {
    const right = await bcrypt.compare(String(secrets.password ?? ""), user?.password_digest ?? (await filler("password")));
    passwordRight = right && user !== null;
  }

  const code = String(secrets.otp ?? "").replace(/\s/g, "");
  const recovery = String(secrets.recovery_code ?? "").trim().toLowerCase();
  fillerOtpSecret ??= generateSecret();
  const secret = (user && otpSecret(user)) ?? fillerOtpSecret;
  const step = code ? otpStep(secret, user?.otp_last_used_step ?? null, code) : null;
  const digests = user?.recovery_code_digests ?? [];
  const matched = recovery ? await matchRecoveryCode(digests, recovery) : null;

  const verdict = { passwordRight, codeGiven: code !== "" || recovery !== "", ok: false };
  if (!user || !passwordRight || secret === fillerOtpSecret) return verdict;
  const appCodeCounts = code !== "" && allowAppCode();
  if (step !== null && appCodeCounts && (await spendOtpStep(user.id, step, conn))) return { ...verdict, ok: true };
  if (matched !== null && (await spendRecoveryCode(user.id, matched, digests, conn))) return { ...verdict, ok: true };
  return verdict;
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
  const digests = (await findUser(user.id, conn))?.recovery_code_digests ?? [];
  const matched = await matchRecoveryCode(digests, candidate);
  return matched !== null && spendRecoveryCode(user.id, matched, digests, conn);
}
