import { registerDeviceRequest, unregisterDeviceRequest, setupConfirmRequest, setupRequest, signInRequest, type SetupConfirmResponse, type SetupResponse } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import { setupThrottle, signInThrottle } from "../../auth/throttle";
import {
  authenticate,
  confirmSecondFactor,
  consumeRecoveryCode,
  createUser,
  findOwner,
  findUser,
  findUserByEmail,
  generateRecoveryCodes,
  provisioningUri,
  secondFactorConfirmed,
  startSecondFactor,
  verifyOtp,
} from "../../auth/users";
import { config } from "../../config";
import { safeEqual, signToken, verifyToken } from "../../crypto";
import { db } from "../../db";
import { HttpError, missing } from "../../errors";
import { SETUP_COOKIE, sessionState, setSetupCookie, signIn, signOut } from "../auth";

const slowDown = () => new HttpError(429, "slow_down", "Too many attempts. Wait a few minutes.");
const wrongCredentials = () => new HttpError(401, "invalid_credentials", "That email, password or code is not right.");

export function accountRoutes(app: FastifyInstance): void {
  // Tells the client where it stands and hands it the CSRF token.
  app.get("/api/session", { config: { public: true } }, async (request, reply) => sessionState(request, reply));

  // Password and second factor together. The reply is the same whichever part
  // was wrong, except that a correct password with no code asks for the code.
  app.post("/api/session", { config: { public: true, account: true } }, async (request, reply) => {
    if (!signInThrottle.allow(request.ip)) throw slowDown();

    const parsed = signInRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw wrongCredentials();
    const body = parsed.data;

    const user = await findUserByEmail(body.email);
    if (!user || !secondFactorConfirmed(user) || !(await authenticate(user, body.password))) throw wrongCredentials();

    const code = body.otp ?? "";
    const recovery = body.recovery_code ?? "";
    if (!code.trim() && !recovery.trim()) throw new HttpError(401, "otp_required", "Enter the code from your authenticator app.");
    if (!((code.trim() && (await verifyOtp(user, code))) || (recovery.trim() && (await consumeRecoveryCode(user, recovery))))) throw wrongCredentials();

    const token = await signIn(request, reply, (await findUser(user.id)) ?? user, body.session);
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
    if (!setupThrottle.allow(request.ip)) throw slowDown();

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

    const uri = provisioningUri(user.email, secret);
    const setupId = signToken("setup", { user_id: user.id }, 3600);
    if (parsed.data.session === "cookie") setSetupCookie(reply, setupId);

    const response: SetupResponse = {
      secret: secret.match(/.{1,4}/g)!.join(" "),
      otp_uri: uri,
      qr_svg: await QRCode.toString(uri, { type: "svg", margin: 1 }),
      setup_id: setupId,
    };
    return reply.code(201).send(response);
  });

  app.post("/api/setup/confirm", { config: { public: true, account: true } }, async (request, reply) => {
    await requireNoOwner();
    if (!setupThrottle.allow(request.ip)) throw slowDown();

    const parsed = setupConfirmRequest.safeParse(request.body ?? {});
    if (!parsed.success) throw missing("otp");

    const setup = verifyToken<{ user_id: number }>("setup", parsed.data.setup_id ?? request.cookies[SETUP_COOKIE]);
    const user = setup ? await findUser(setup.user_id) : null;
    if (!user || secondFactorConfirmed(user)) throw new HttpError(422, "setup_expired", "Start setup again.");
    if (!(await verifyOtp(user, parsed.data.otp))) {
      throw new HttpError(422, "invalid_code", "That code is not right. Check the time on your phone and try the next one.");
    }

    const codes = await generateRecoveryCodes(user);
    await confirmSecondFactor(user);
    const token = await signIn(request, reply, (await findUser(user.id)) ?? user, parsed.data.session);
    const state = await sessionState(request, reply, token);

    const response: SetupConfirmResponse = { recovery_codes: codes, csrf_token: state.csrf_token };
    if (token) response.token = token;
    return response;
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

async function requireNoOwner(): Promise<void> {
  if (await findOwner()) throw new HttpError(403, "already_set_up", "This journal already has its owner.");
}
