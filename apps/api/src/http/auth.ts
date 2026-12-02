import type { SessionState } from "@second-self/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createSession, csrfToken, destroySession, findSession, type SessionKind } from "../auth/sessions";
import { findOwner, secondFactorConfirmed } from "../auth/users";
import { config } from "../config";
import { randomToken, safeEqual } from "../crypto";
import type { Session, User } from "../db/schema";
import { reminderPolicy } from "../domain/reminder-engine";
import { HttpError } from "../errors";

// Who is asking, and whether a request that changes something may proceed.
//
// The web app signs in with an httpOnly cookie and must echo a CSRF token on
// every change. The iPhone app sends a bearer token, which a hostile page
// cannot make a browser send, so it needs no CSRF token.

export const SESSION_COOKIE = "_second_self_session";
export const CSRF_COOKIE = "_second_self_csrf";
export const SETUP_COOKIE = "_second_self_setup";

export interface Auth {
  user: User | null;
  session: Session | null;
  via: "cookie" | "bearer" | null;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: Auth;
  }
  interface FastifyContextConfig {
    /** No sign-in needed. */
    public?: boolean;
    /** Protected by a signed token in the URL instead of a session, so no CSRF token applies. */
    tokenSigned?: boolean;
    /** An account route: asking for a token session (the iPhone app) needs no CSRF token. */
    account?: boolean;
  }
}

// The cookie outlives the session on purpose: the server decides when a session
// lapses (after sessionDays without use), so the browser only has to keep the token.
function cookieOptions(maxAgeDays = 400) {
  return { path: "/", httpOnly: true, sameSite: "strict" as const, secure: config().secureCookies, maxAge: maxAgeDays * 86_400 };
}

function bearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  return header?.startsWith("Bearer ") ? header.slice(7).trim() : null;
}

/** True when the request asks for a token session rather than a cookie. */
function wantsTokenSession(request: FastifyRequest): boolean {
  return (request.body as { session?: unknown } | undefined)?.session === "token";
}

export function registerAuth(app: FastifyInstance): void {
  app.decorateRequest("auth", null as unknown as Auth);

  app.addHook("onRequest", async (request) => {
    request.auth = { user: null, session: null, via: null };
    const token = bearer(request);
    if (token) {
      const found = await findSession(token, "token");
      if (found) request.auth = { ...found, via: "bearer" };
      return;
    }
    const found = await findSession(request.cookies[SESSION_COOKIE], "cookie");
    if (found) request.auth = { ...found, via: "cookie" };
  });

  // Runs once the body is parsed, since an account route's exemption depends on it.
  app.addHook("preHandler", async (request) => {
    const route = request.routeOptions.config;
    // Which route this is comes from the router, never from how the address was
    // spelled: the router decodes percent-encoding before it matches, so
    // "/%61pi/entries" is the entries route too. The spelling still counts as
    // well, so an address under /api/ that matched no API route (the static
    // file route, or none at all) is refused like one that did.
    const pattern = request.routeOptions.url;
    if (!pattern?.startsWith("/api/") && !request.url.startsWith("/api/")) return;

    const changes = !["GET", "HEAD", "OPTIONS"].includes(request.method);
    if (changes && !route.tokenSigned && !bearer(request) && !(route.account && wantsTokenSession(request))) verifyCsrf(request);

    if (!route.public && !route.tokenSigned && !(request.auth.user && secondFactorConfirmed(request.auth.user))) {
      throw new HttpError(401, "signed_out", "Sign in to continue.");
    }
  });
}

function expectedCsrfToken(request: FastifyRequest): string | null {
  if (request.auth.session) return csrfToken(request.auth.session.csrf_secret);
  const secret = request.cookies[CSRF_COOKIE];
  return secret ? csrfToken(secret) : null;
}

function verifyCsrf(request: FastifyRequest): void {
  const stale = () => new HttpError(403, "csrf", "Your session has gone stale. Reload and try again.");

  // A browser says where a request came from. It must be this app, or an origin we were told to trust.
  const origin = request.headers.origin;
  if (origin) {
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      throw stale();
    }
    if (host !== request.headers.host && !config().corsOrigins.includes(origin)) throw stale();
  }

  const expected = expectedCsrfToken(request);
  const given = request.headers["x-csrf-token"];
  if (!expected || typeof given !== "string" || !safeEqual(given, expected)) throw stale();
}

/** Where the client stands, with the CSRF token it needs for its next change. */
export async function sessionState(request: FastifyRequest, reply: FastifyReply, token?: string): Promise<SessionState> {
  const owner = await findOwner();
  const user = request.auth.user && secondFactorConfirmed(request.auth.user) ? request.auth.user : null;

  let csrf: string;
  if (request.auth.session) {
    csrf = csrfToken(request.auth.session.csrf_secret);
  } else if (bearer(request)) {
    csrf = ""; // a token client never needs one
  } else {
    let secret = request.cookies[CSRF_COOKIE];
    if (!secret) {
      secret = randomToken(24);
      reply.setCookie(CSRF_COOKIE, secret, cookieOptions());
    }
    csrf = csrfToken(secret);
  }

  const state: SessionState = {
    state: owner === null ? "setup_required" : user ? "signed_in" : "signed_out",
    setup_token_required: owner === null && !!config().setupToken,
    user: user ? { email: user.email, recovery_codes_left: user.recovery_code_digests.length, time_zone: user.time_zone, reminders: reminderSettings(user) } : null,
    csrf_token: csrf,
  };
  if (token) state.token = token;
  return state;
}

/** The reminder settings in effect, beside the server's defaults, so the app can offer a way back to them. */
function reminderSettings(user: User): NonNullable<NonNullable<SessionState["user"]>["reminders"]> {
  const effective = reminderPolicy(user);
  const defaults = config().reminders;
  return {
    nudge_minutes: effective.nudgeAfterMinutes,
    max_nudges: effective.maxNudges,
    nudge_minutes_default: defaults.nudgeAfterMinutes,
    max_nudges_default: defaults.maxNudges,
    nudge_minutes_set: user.reminder_nudge_minutes !== null,
    max_nudges_set: user.reminder_max_nudges !== null,
  };
}

/** Starts a fresh session for the user. Returns the bearer token when one was asked for. */
export async function signIn(request: FastifyRequest, reply: FastifyReply, user: User, kind: SessionKind): Promise<string | undefined> {
  if (request.auth.session) await destroySession(request.auth.session);
  const { token, session } = await createSession(user, kind, request.headers["user-agent"]);
  request.auth = { user, session, via: kind === "cookie" ? "cookie" : "bearer" };
  if (kind === "token") return token;

  reply.setCookie(SESSION_COOKIE, token, cookieOptions());
  reply.clearCookie(SETUP_COOKIE, { path: "/" });
  return undefined;
}

export async function signOut(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.auth.session) await destroySession(request.auth.session);
  const wasBearer = request.auth.via === "bearer";
  request.auth = { user: null, session: null, via: null };
  if (wasBearer) return;

  reply.clearCookie(SESSION_COOKIE, { path: "/" });
  // Forget the CSRF secret this browser had, so the reply issues a new one.
  delete request.cookies[CSRF_COOKIE];
}

export function setSetupCookie(reply: FastifyReply, setupId: string): void {
  reply.setCookie(SETUP_COOKIE, setupId, { ...cookieOptions(), maxAge: 3600 });
}
