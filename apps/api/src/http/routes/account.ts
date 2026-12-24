import {
  changePasswordRequest,
  confirmNewAuthenticatorRequest,
  endSessionsRequest,
  newAuthenticatorRequest,
  newRecoveryCodesRequest,
  registerDeviceRequest,
  unregisterDeviceRequest,
  setupConfirmRequest,
  setupRequest,
  signInRequest,
  type ChangePasswordResponse,
  type NewAuthenticatorResponse,
  type RecoveryCodesResponse,
  type SessionsResponse,
  type SetupConfirmResponse,
  type SetupResponse,
} from "@second-self/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Session } from "../../db/schema";
import QRCode from "qrcode";
import { endOtherSessions, endSession, listSessions } from "../../auth/sessions";
import { allowSetup, allowSignIn, appCodesStopped, startAccountCheck, startAppCodeCheck, startSecretCheck } from "../../auth/throttle";
import {
  checkCredentials,
  checkPassword,
  type Secrets,
  confirmNewAuthenticator,
  confirmSecondFactor,
  createUser,
  findOwner,
  findUser,
  findUserByEmail,
  generateRecoveryCodes,
  provisioningUri,
  secondFactorConfirmed,
  setPassword,
  startNewAuthenticator,
  startSecondFactor,
  verifyOtp,
} from "../../auth/users";
import { config } from "../../config";
import { safeEqual, signToken, verifyToken } from "../../crypto";
import { db } from "../../db";
import { HttpError, missing, notFound } from "../../errors";
import { idParam, parseBody } from "../validate";
import { SETUP_COOKIE, sessionState, setSetupCookie, signIn, signOut, adoptSession } from "../auth";

const slowDown = () => new HttpError(429, "slow_down", "Too many attempts. Wait a few minutes.");
const wrongCredentials = () => new HttpError(401, "invalid_credentials", "That email, password or code is not right.");
const wrongNewCode = () => new HttpError(422, "invalid_code", "That code is not right. Check the time on your phone and try the next one.");
const guardedReply = () =>
  new HttpError(429, "guarded", "There have been many wrong sign-in attempts lately. Enter your password and the code from your authenticator app together. If that does not work, use a recovery code.");

export function accountRoutes(app: FastifyInstance): void {
  // Tells the client where it stands and hands it the CSRF token.
  app.get("/api/session", { config: { public: true } }, async (request, reply) => sessionState(request, reply));

  // Password and second factor together. The reply is the same whichever part
  // was wrong, except that a correct password with no code asks for the code.
  app.post("/api/session", { config: { public: true, account: true } }, async (request, reply) => {
    if (!allowSignIn(request.ip)) throw slowDown();

    // Every failure counts against the limit for everywhere together; while
    // that limit is met, every failure gets the same reply (src/auth/throttle.ts).
    const check = startSecretCheck();
    const fail = (error: HttpError) => (check.guarded || appCodesStopped() ? guardedReply() : error);

    const parsed = signInRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw fail(wrongCredentials());
    const body = parsed.data;

    // The same work whichever secret is wrong (src/auth/users.ts), so the time
    // a reply takes says no more than the reply does.
    const user = await findUserByEmail(body.email);
    const appCode = startAppCodeCheck();
    const verdict = await checkCredentials(user?.id ?? null, { password: body.password, otp: body.otp, recovery_code: body.recovery_code }, db(), appCode.allow);
    if (!verdict.ok) {
      if (verdict.passwordRight && !verdict.codeGiven) throw fail(new HttpError(401, "otp_required", "Enter the code from your authenticator app."));
      throw fail(wrongCredentials());
    }

    check.succeeded();
    appCode.succeeded();
    const token = await signIn(request, reply, (await findUser(user!.id)) ?? user!, body.session);
    // A full sign-in can always sign every other device out, so a stolen session can never keep the owner out.
    if (body.end_other_sessions) await endOtherSessions(user!.id, request.auth.session!.id);
    return sessionState(request, reply, token);
  });

  app.delete("/api/session", { config: { public: true } }, async (request, reply) => {
    await signOut(request, reply);
    return sessionState(request, reply);
  });

  // First run: create the one account and switch on its second factor. Once an
  // account is confirmed these two routes refuse everything.
  app.post("/api/setup", { config: { public: true, account: true } }, async (request, reply) => {
    await requireNoOwner();
    if (!allowSetup(request.ip)) throw slowDown();

    const expected = config().setupToken;
    const given = String((request.body as { setup_token?: unknown } | undefined)?.setup_token ?? "");
    if (config().env === "production" && !expected) {
      throw new HttpError(403, "setup_locked", "Set SETUP_TOKEN on the server to create the account.");
    }
    if (expected && !safeEqual(expected, given)) throw new HttpError(403, "setup_token", "That setup token is not right.");

    const parsed = setupRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw missing(String(parsed.error.issues[0]?.path[0] ?? "email"));

    const { user, secret } = await db()
      .transaction()
      .execute(async (tx) => {
        // An abandoned setup can simply be started again.
        await tx.deleteFrom("users").where("otp_confirmed_at", "is", null).execute();
        const created = await createUser(parsed.data.email, parsed.data.password, tx);
        return { user: created, secret: await startSecondFactor(created, tx) };
      });

    const setupId = signToken("setup", { user_id: user.id }, 3600);
    if (parsed.data.session === "cookie") setSetupCookie(reply, setupId);

    const response: SetupResponse = { ...(await enrollment(user.email, secret)), setup_id: setupId };
    return reply.code(201).send(response);
  });

  app.post("/api/setup/confirm", { config: { public: true, account: true } }, async (request, reply) => {
    await requireNoOwner();
    if (!allowSetup(request.ip)) throw slowDown();

    const parsed = setupConfirmRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw missing("otp");

    const setup = verifyToken<{ user_id: number }>("setup", parsed.data.setup_id ?? request.cookies[SETUP_COOKIE]);
    const user = setup ? await findUser(setup.user_id) : null;
    if (!user || secondFactorConfirmed(user)) throw new HttpError(422, "setup_expired", "Start setup again.");
    if (!(await verifyOtp(user, parsed.data.otp))) {
      throw wrongNewCode();
    }

    const codes = await generateRecoveryCodes(user);
    await confirmSecondFactor(user);
    const token = await signIn(request, reply, (await findUser(user.id)) ?? user, parsed.data.session);
    const state = await sessionState(request, reply, token);

    const response: SetupConfirmResponse = { recovery_codes: codes, csrf_token: state.csrf_token };
    if (token) response.token = token;
    return response;
  });

  // A lost phone: the password and a recovery code set up a new authenticator
  // app, signed in or not. This checks them as sign-in does, with the same
  // limits and the same one reply for every failure. It changes nothing.
  app.post("/api/authenticator", { config: { public: true, account: true } }, async (request): Promise<NewAuthenticatorResponse> => {
    if (!allowSignIn(request.ip)) throw slowDown();
    const check = startSecretCheck();

    const parsed = newAuthenticatorRequest.safeParse(request.body ?? {});
    const started = parsed.success ? await startNewAuthenticator(parsed.data.email, parsed.data.password, parsed.data.recovery_code) : null;
    if (!started) throw check.guarded || appCodesStopped() ? guardedReply() : wrongCredentials();

    check.succeeded();
    return { ...(await enrollment(started.email, started.secret)), reset_id: started.resetId };
  });

  // A code from the new app switches over and signs this client in afresh.
  app.post("/api/authenticator/confirm", { config: { public: true, account: true } }, async (request, reply): Promise<SetupConfirmResponse> => {
    if (!allowSignIn(request.ip)) throw slowDown();

    const parsed = confirmNewAuthenticatorRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw missing(String(parsed.error.issues[0]?.path[0] ?? "otp"));

    const done = await confirmNewAuthenticator(parsed.data.reset_id, parsed.data.otp, parsed.data.session, request.headers["user-agent"]);
    if (done === "expired") throw new HttpError(422, "reset_expired", "Start again.");
    if (done === "wrong_code") throw wrongNewCode();

    const token = adoptSession(request, reply, done.user, done.session, done.token);
    const state = await sessionState(request, reply, token);
    return { recovery_codes: done.codes, csrf_token: state.csrf_token, ...(token ? { token } : {}) };
  });

  // Registers this phone for native push. Nothing is sent in phase 1.
  app.post("/api/devices", async (request, reply) => {
    const parsed = registerDeviceRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw missing(String(parsed.error.issues[0]?.path[0] ?? "push_token"));

    const device = await db()
      .insertInto("devices")
      .values({ user_id: request.auth.user!.id, platform: parsed.data.platform, push_token: parsed.data.push_token, name: parsed.data.name ?? null })
      .onConflict((conflict) =>
        conflict.column("push_token").doUpdateSet({ user_id: request.auth.user!.id, platform: parsed.data.platform, name: parsed.data.name ?? null, updated_at: new Date() }),
      )
      .returning("id")
      .executeTakeFirstOrThrow();
    return reply.code(201).send({ device: { id: device.id } });
  });

  // Turning notifications off on a device forgets it, so nothing more is sent there.
  app.delete("/api/devices", async (request) => {
    const parsed = unregisterDeviceRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw missing("push_token");

    const removed = await db()
      .deleteFrom("devices")
      .where("user_id", "=", request.auth.user!.id)
      .where("push_token", "=", parsed.data.push_token)
      .executeTakeFirst();
    return { removed: Number(removed.numDeletedRows) };
  });
}

/**
 * The owner's own account: which devices are signed in, ending any of them,
 * changing the password and making new recovery codes. All behind the sign-in
 * (and the CSRF token for a browser), like every other route. The secret
 * checks here are throttled exactly like signing in, so a stolen session
 * cannot be used to guess the password or a code any faster.
 */
export function accountSecurityRoutes(app: FastifyInstance): void {
  app.get("/api/account/sessions", async (request): Promise<SessionsResponse> => sessionsOf(request));

  // Signing other devices out needs a current code: otherwise a stolen session
  // could sign the owner out again and again, as fast as they sign back in.
  app.delete("/api/account/sessions", async (request): Promise<SessionsResponse> => {
    await requireSecrets(request, parseBody(endSessionsRequest, request.body));
    await endOtherSessions(request.auth.user!.id, request.auth.session!.id);
    return sessionsOf(request);
  });

  app.delete<{ Params: { id: string } }>("/api/account/sessions/:id", async (request, reply): Promise<SessionsResponse> => {
    const id = idParam(request.params.id);
    // Ending the session this request came with is signing out, which is always free.
    if (id === request.auth.session!.id) {
      await signOut(request, reply);
      return { sessions: [] };
    }
    await requireSecrets(request, parseBody(endSessionsRequest, request.body));
    if (!(await endSession(request.auth.user!.id, id))) throw notFound();
    return sessionsOf(request);
  });

  // The current password and a second factor: a phone left unlocked, or a
  // stolen session, is not enough to take the account over.
  app.post("/api/account/password", async (request): Promise<ChangePasswordResponse> => {
    const body = parseBody(changePasswordRequest, request.body);
    checkPassword(body.new_password); // before any check, so a recovery code is never spent on a refusal
    await requireSecrets(request, { password: body.current_password, otp: body.otp, recovery_code: body.recovery_code });

    const user = request.auth.user!;
    await setPassword(user, body.new_password);
    return { sessions_ended: await endOtherSessions(user.id, request.auth.session!.id) };
  });

  app.post("/api/account/recovery-codes", async (request): Promise<RecoveryCodesResponse> => {
    const parsed = newRecoveryCodesRequest.safeParse(request.body ?? {});
    await requireSecrets(request, { otp: parsed.success ? parsed.data.otp : "" });
    return { recovery_codes: await generateRecoveryCodes(request.auth.user!) };
  });
}

/**
 * The account's own secret check, for a signed-in session: the per-address
 * limit, the hard limit on failures per session and from all sessions, and the
 * count of failures from everywhere that guards sign-in (src/auth/throttle.ts).
 */
async function requireSecrets(request: FastifyRequest, secrets: Secrets): Promise<void> {
  if (!allowSignIn(request.ip)) throw slowDown();
  const account = startAccountCheck(request.auth.session!.id);
  if (!account) throw slowDown();
  const guard = startSecretCheck();
  if (!(await checkCredentials(request.auth.user!.id, secrets)).ok) throw wrongCredentials();
  guard.succeeded();
  account.succeeded();
}

/** What an authenticator app needs to take on a secret: a QR code, or the secret typed by hand. */
async function enrollment(email: string, secret: string): Promise<Omit<SetupResponse, "setup_id">> {
  const uri = provisioningUri(email, secret);
  return {
    secret: secret.match(/.{1,4}/g)!.join(" "),
    otp_uri: uri,
    qr_svg: await QRCode.toString(uri, { type: "svg", margin: 1 }),
  };
}

async function sessionsOf(request: FastifyRequest): Promise<SessionsResponse> {
  const current = request.auth.session?.id;
  return { sessions: (await listSessions(request.auth.user!.id)).map((session) => presentSession(session, current)) };
}

function presentSession(session: Session, currentId: number | undefined): SessionsResponse["sessions"][number] {
  return {
    id: session.id,
    kind: session.kind,
    user_agent: session.user_agent,
    created_at: session.created_at.toISOString(),
    last_seen_at: session.last_seen_at.toISOString(),
    current: session.id === currentId,
  };
}

async function requireNoOwner(): Promise<void> {
  if (await findOwner()) throw new HttpError(403, "already_set_up", "This journal already has its owner.");
}
