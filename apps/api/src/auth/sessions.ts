import { config } from "../config";
import { hmac, randomToken, sha256 } from "../crypto";
import { db, type Db } from "../db";
import type { Session, User } from "../db/schema";

// A session is a random token the client holds and a row that knows its hash.
// The web app keeps the token in an httpOnly cookie; the iPhone app keeps it in
// the keychain and sends it as a bearer token.

export type SessionKind = "cookie" | "token";

const TOUCH_AFTER_MS = 5 * 60 * 1000;

/** When a session used right now would lapse if never used again. */
function expiry(): Date {
  return new Date(Date.now() + config().sessionDays * 86_400_000);
}

export async function createSession(user: User, kind: SessionKind, userAgent: string | undefined, conn: Db = db()): Promise<{ token: string; session: Session }> {
  await conn.deleteFrom("sessions").where("expires_at", "<", new Date()).execute(); // sweep out the lapsed ones
  const token = randomToken();
  const session = await conn
    .insertInto("sessions")
    .values({
      user_id: user.id,
      kind,
      token_digest: sha256(token),
      csrf_secret: randomToken(24),
      user_agent: userAgent?.slice(0, 500) ?? null,
      expires_at: expiry(),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return { token, session };
}

/** The live session for a token of the given kind, with its user. */
export async function findSession(token: string | undefined, kind: SessionKind, conn: Db = db()): Promise<{ session: Session; user: User } | null> {
  if (!token) return null;
  const session = await conn
    .selectFrom("sessions")
    .selectAll()
    .where("token_digest", "=", sha256(token))
    .where("kind", "=", kind)
    .where("expires_at", ">", new Date())
    .executeTakeFirst();
  if (!session) return null;

  const user = await conn.selectFrom("users").selectAll().where("id", "=", session.user_id).executeTakeFirst();
  if (!user) return null;

  // A session lasts as long as it is used: each visit pushes its expiry out again.
  if (Date.now() - session.last_seen_at.getTime() > TOUCH_AFTER_MS) {
    await conn.updateTable("sessions").set({ last_seen_at: new Date(), expires_at: expiry() }).where("id", "=", session.id).execute();
  }
  return { session, user };
}

export async function destroySession(session: Session, conn: Db = db()): Promise<void> {
  await conn.deleteFrom("sessions").where("id", "=", session.id).execute();
}

/** The token a browser must echo in X-CSRF-Token, derived from a secret only its cookies can name. */
export function csrfToken(secret: string): string {
  return hmac("csrf", secret);
}
