import bcrypt from "bcryptjs";
import { sql } from "kysely";
import { generateSecret, generateSync, generateURI } from "otplib";
import { randomInt } from "node:crypto";
import { config } from "../config";
import { decrypt, encrypt, safeEqual, sha256, signToken, verifyToken } from "../crypto";
import { db, json, type Db } from "../db";
import type { Session, User } from "../db/schema";
import { invalid } from "../errors";
import { createSession, type SessionKind } from "./sessions";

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
  await storePassword(user.id, await hashPassword(password), conn);
}

/** Slow, so never done while the account is locked. */
export async function hashPassword(password: string): Promise<string> {
  checkPassword(password);
  return bcrypt.hash(password, cost("password"));
}

export async function storePassword(userId: number, digest: string, conn: Db): Promise<void> {
  await conn.updateTable("users").set({ password_digest: digest, updated_at: new Date() }).where("id", "=", userId).execute();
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
  return step !== null && spendOtpStep(user, step, conn);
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

/** Marks a time step used, unless that step or a later one was used first, or the code was checked against a secret since replaced. */
async function spendOtpStep(read: User, step: number, conn: Db): Promise<boolean> {
  const result = await conn
    .updateTable("users")
    .set({ otp_last_used_step: step, updated_at: new Date() })
    .where("id", "=", read.id)
    .where("otp_secret", "=", read.otp_secret)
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
  /** Set when everything asked for was right. Nothing is spent until `spendAndWrite` takes it. */
  approved: Approval | null;
}

/** Secrets that were right for the account as it was read. */
export interface Approval {
  user: User;
  passwordChecked: boolean;
  /** The app code's time step, tried before the recovery code. */
  step: number | null;
  /** The digest the recovery code matched. */
  recovery: string | null;
}

/**
 * Checks a password and a second factor for an account, doing the same work
 * whether the password was right or wrong, whether the account exists, and
 * however many recovery codes are left: the work depends only on which
 * secrets were sent. Every code sent is checked and none is spent: that is
 * for `spendAndWrite`, together with whatever the secrets were asked for.
 * `allowAppCode` is asked, once the password is right, whether an app code may
 * count.
 */
export async function checkCredentials(userId: number | null, secrets: Secrets, allowAppCode: () => boolean = () => true): Promise<Verdict> {
  const found = await findUser(userId ?? -1);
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

  const verdict = { passwordRight, codeGiven: code !== "" || recovery !== "", approved: null };
  if (!user || !passwordRight || secret === fillerOtpSecret) return verdict;
  const appCodeCounts = code !== "" && allowAppCode();
  const approval: Approval = { user, passwordChecked: secrets.password !== undefined, step: appCodeCounts ? step : null, recovery: matched };
  return approval.step === null && approval.recovery === null ? verdict : { ...verdict, approved: approval };
}

/**
 * Spends the code that was approved and makes the change it was asked for, in
 * one transaction that holds the account's row, so neither can happen after
 * the authenticator or the password was replaced: whatever the code and the
 * password were checked against must still be what is stored. With a
 * `sessionId`, that session must still be live too. Null when refused, with
 * nothing spent or written. Keep `write` quick: do slow hashing before.
 */
export async function spendAndWrite<T>(approval: Approval, sessionId: number | null, write: (tx: Db, user: User) => Promise<T>): Promise<T | null> {
  const read = approval.user;
  return db()
    .transaction()
    .execute(async (tx) => {
      const user = await lockAccount(read.id, sessionId, tx);
      if (!user || !secondFactorConfirmed(user) || user.otp_secret !== read.otp_secret) return null;
      if (approval.passwordChecked && user.password_digest !== read.password_digest) return null;
      const spent =
        (approval.step !== null && (await spendOtpStep(user, approval.step, tx))) ||
        (approval.recovery !== null && user.recovery_code_digests.includes(approval.recovery) && (await spendRecoveryCode(user.id, approval.recovery, user.recovery_code_digests, tx)));
      return spent ? write(tx, (await findUser(user.id, tx))!) : null;
    });
}

/**
 * The account, its row locked until the transaction ends. Everything that
 * replaces its secrets or adds a session takes this lock, so they happen one
 * after the other. Null when the session given has ended meanwhile.
 */
export async function lockAccount(userId: number, sessionId: number | null, tx: Db): Promise<User | null> {
  const user = await tx.selectFrom("users").selectAll().where("id", "=", userId).forUpdate().executeTakeFirst();
  if (!user) return null;
  if (sessionId !== null) {
    const session = await tx.selectFrom("sessions").select("id").where("id", "=", sessionId).where("user_id", "=", userId).forUpdate().executeTakeFirst();
    if (!session) return null;
  }
  return user;
}

export async function confirmSecondFactor(user: User, conn: Db = db()): Promise<void> {
  await conn.updateTable("users").set({ otp_confirmed_at: new Date(), updated_at: new Date() }).where("id", "=", user.id).execute();
}

/** Returns the plain codes once; only their digests are stored. */
export async function generateRecoveryCodes(user: User, conn: Db = db()): Promise<string[]> {
  const { codes, digests } = await makeRecoveryCodes();
  await storeRecoveryCodes(user.id, digests, conn);
  return codes;
}

export async function storeRecoveryCodes(userId: number, digests: string[], conn: Db): Promise<void> {
  await conn.updateTable("users").set({ recovery_code_digests: json(digests), updated_at: new Date() }).where("id", "=", userId).execute();
}

/** A full set of new codes with their digests. Stores nothing. Slow, so never done while the account is locked. */
export async function makeRecoveryCodes(): Promise<{ codes: string[]; digests: string[] }> {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const part = () => Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join("");
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => `${part()}-${part()}`);
  return { codes, digests: await Promise.all(codes.map((code) => bcrypt.hash(code, cost("recovery")))) };
}

export async function consumeRecoveryCode(user: User, code: unknown, conn: Db = db()): Promise<boolean> {
  const candidate = String(code ?? "").trim().toLowerCase();
  if (!candidate) return false;
  const digests = (await findUser(user.id, conn))?.recovery_code_digests ?? [];
  const matched = await matchRecoveryCode(digests, candidate);
  return matched !== null && spendRecoveryCode(user.id, matched, digests, conn);
}

// --- a new authenticator app, for a lost phone ------------------------------------
//
// The password and a recovery code start it; a code from the new app finishes
// it. In between, everything lives in the signed token the client holds, so
// until the end the old app, codes and sessions keep working. The stored
// secret is never read: this also works when the server can no longer decrypt it.

const RESET_PURPOSE = "authenticator";
const RESET_SECONDS = 15 * 60;

interface ResetToken {
  user_id: number;
  /** The new secret, encrypted. */
  secret: string;
  /** Hashes of the stored digests it was started with: once either is gone, so is the reset. */
  recovery: string;
  password: string;
}

/**
 * Checks the password and a recovery code, spending nothing and doing the same
 * work whichever is wrong and whether the account exists. Null when refused.
 */
export async function startNewAuthenticator(email: string, password: string, recoveryCode: string): Promise<{ email: string; secret: string; resetId: string } | null> {
  const found = await findUserByEmail(email);
  const user = found && secondFactorConfirmed(found) ? found : null;
  const passwordRight = await bcrypt.compare(password, user?.password_digest ?? (await filler("password")));
  const matched = await matchRecoveryCode(user?.recovery_code_digests ?? [], recoveryCode.trim().toLowerCase());
  if (!user || !passwordRight || matched === null) return null;

  const secret = generateSecret();
  const payload: ResetToken = { user_id: user.id, secret: encrypt(secret), recovery: sha256(matched), password: sha256(user.password_digest) };
  return { email: user.email, secret, resetId: signToken(RESET_PURPOSE, payload, RESET_SECONDS) };
}

function resetStillHolds(reset: ResetToken, user: User | null | undefined): user is User {
  return (
    !!user &&
    secondFactorConfirmed(user) &&
    sha256(user.password_digest) === reset.password &&
    user.recovery_code_digests.some((digest) => sha256(digest) === reset.recovery)
  );
}

export type NewAuthenticator = { user: User; codes: string[]; token: string; session: Session };

/**
 * Switches the account to the new app: its secret, new recovery codes, every
 * session ended and one new one, every device's notifications stopped (the
 * lost phone's among them), all or nothing. "expired" when the reset no
 * longer holds, "wrong_code" when the code is not the new app's.
 */
export async function confirmNewAuthenticator(resetId: string, code: string, kind: SessionKind, userAgent: string | undefined): Promise<NewAuthenticator | "expired" | "wrong_code"> {
  const reset = verifyToken<ResetToken>(RESET_PURPOSE, resetId);
  const secret = reset && decrypt(reset.secret);
  if (!reset || !secret || !resetStillHolds(reset, await findUser(reset.user_id))) return "expired";
  const step = otpStep(secret, null, code);
  if (step === null) return "wrong_code";

  const { codes, digests } = await makeRecoveryCodes(); // slow, so before the lock
  return db()
    .transaction()
    .execute(async (tx) => {
      const locked = await lockAccount(reset.user_id, null, tx);
      if (!resetStillHolds(reset, locked)) return "expired";
      const now = new Date();
      const user = await tx
        .updateTable("users")
        .set({ otp_secret: reset.secret, otp_confirmed_at: now, otp_last_used_step: step, recovery_code_digests: json(digests), updated_at: now })
        .where("id", "=", locked.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await tx.deleteFrom("sessions").where("user_id", "=", user.id).execute();
      await tx.deleteFrom("devices").where("user_id", "=", user.id).execute();
      return { user, codes, ...(await createSession(user, kind, userAgent, tx)) };
    });
}
