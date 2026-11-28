import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config";

// Signing and encryption, all keyed from the server's secrets.

function key(purpose: string, secret = config().secretKeyBase): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "second-self", purpose, 32));
}

export function hmac(purpose: string, data: string): string {
  return createHmac("sha256", key(purpose)).update(data).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** A random lowercase key in the style Active Storage used, so old and new keys look alike. */
export function randomKey(length = 28): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  return Array.from(randomBytes(length), (byte) => alphabet[byte % 36]).join("");
}

/**
 * A tamper-proof token carrying a small payload, optionally expiring. The
 * purpose is part of the signature, so a token for one use is useless for another.
 */
export function signToken(purpose: string, payload: unknown, expiresInSeconds?: number): string {
  const body = Buffer.from(
    JSON.stringify({ p: payload, e: expiresInSeconds ? Math.floor(Date.now() / 1000) + expiresInSeconds : null }),
  ).toString("base64url");
  return `${body}.${hmac(`token:${purpose}`, body)}`;
}

export function verifyToken<T>(purpose: string, token: string | undefined | null): T | null {
  if (!token) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, hmac(`token:${purpose}`, body))) return null;
  try {
    const { p, e } = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { p: T; e: number | null };
    if (e !== null && e < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch {
    return null;
  }
}

/** When a signed token stops working, or null if it never does. */
export function tokenExpiry(token: string): Date | null {
  try {
    const { e } = JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as { e: number | null };
    return e === null ? null : new Date(e * 1000);
  } catch {
    return null;
  }
}

// AES-256-GCM for the one secret kept in the database: the second-factor key.

const ENCRYPTED_PREFIX = "v1";

export function encrypt(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("otp-secret", config().encryptionKey), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [ENCRYPTED_PREFIX, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(":");
}

/** Null when the value was not written by `encrypt` with this key (for example a value Rails encrypted). */
export function decrypt(stored: string | null): string | null {
  if (!stored) return null;
  const [prefix, iv, tag, data] = stored.split(":");
  if (prefix !== ENCRYPTED_PREFIX || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key("otp-secret", config().encryptionKey), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
