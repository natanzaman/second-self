import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify, { LogController, type FastifyInstance } from "fastify";
import { config } from "../config";
import { getPool } from "../db";
import { HttpError } from "../errors";
import { registerAuth } from "./auth";
import { accountRoutes, accountSecurityRoutes } from "./routes/account";
import { actionRoutes } from "./routes/actions";
import { entityRoutes } from "./routes/entities";
import { entryRoutes } from "./routes/entries";
import { importRoutes } from "./routes/imports";
import { importReadRoutes } from "./routes/imports-read";
import { journalRoutes } from "./routes/journal";
import { letterRoutes } from "./routes/letters";
import { chapterRoutes } from "./routes/chapters";
import { decisionRoutes } from "./routes/decisions";
import { wallRoutes } from "./routes/wall";
import { bookRoutes } from "./routes/book";
import { listenRoutes } from "./routes/listen";
import { lookBackRoutes } from "./routes/look-back";
import { memoryRoutes } from "./routes/memories";
import { trackRoutes } from "./routes/tracks";
import { uploadRoutes } from "./routes/uploads";
import { registerWeb } from "./web";

// Everything a client does goes through this API.

export async function buildApp(options: { logStream?: NodeJS.WritableStream } = {}): Promise<FastifyInstance> {
  const settings = config();
  const logger = options.logStream
    ? { level: "info", stream: options.logStream }
    : settings.env === "test"
      ? false
      : { level: process.env.LOG_LEVEL || "info" };
  const app = Fastify({
    // Behind a TLS-terminating proxy: believe its forwarded scheme and host, and
    // take the caller's address from X-Forwarded-For by counting hops from the
    // right. Each proxy appends the address it saw, so the entries the caller
    // wrote are always further left than any proxy's, and are never taken.
    // (A bare number is refused by Fastify 5, which wants the proxy's own address
    // checked too; Render's proxies have no published addresses, and the service
    // can be reached only through them.)
    trustProxy: settings.trustedProxyHops > 0 ? (_address: string, hop: number) => hop < settings.trustedProxyHops : false,
    logger,
    // Fastify's own request log prints the full URL. Ours (below) does not.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 5 * 1024 * 1024,
    // Signed upload and file tokens ride in the path and are longer than the default allows.
    routerOptions: { maxParamLength: 4096 },
  });

  // Journal content never goes to the logs: only the method, the route's pattern
  // (never the URL, which can carry search text and file names), and the outcome.
  app.addHook("onResponse", async (request, reply) => {
    if (request.routeOptions.url === "/up") return;
    request.log.info({ method: request.method, route: request.routeOptions.url ?? "(unmatched)", status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, "request");
  });

  // A change with no body (archive, confirm, retry) is still a valid JSON request.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => {
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch {
      done(Object.assign(new Error("Malformed JSON"), { statusCode: 400 }));
    }
  });

  await app.register(cookie);
  if (settings.corsOrigins.length > 0) {
    await app.register(cors, {
      origin: settings.corsOrigins,
      credentials: true,
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE"],
      allowedHeaders: ["Content-Type", "Authorization", "X-CSRF-Token"],
    });
  }

  // In production everything is HTTPS: plain requests are sent there, and browsers are told to stay.
  // (FORCE_SSL=false, for trying a production build on localhost, switches this off with the Secure cookie flag.)
  if (settings.secureCookies) {
    app.addHook("onRequest", async (request, reply) => {
      if (request.protocol === "https" || request.url === "/up") return;
      if (request.method === "GET" || request.method === "HEAD") return reply.redirect(`https://${request.host}${request.url}`, 301);
      throw new HttpError(403, "https_required", "Use HTTPS.");
    });
  }

  app.addHook("onSend", async (_request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    if (settings.secureCookies) reply.header("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  });

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
    if (error instanceof HttpError) return reply.code(error.status).send({ error: error.code, message: error.message });
    // Malformed JSON, an oversized body and the like, as Fastify reports them.
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: "invalid", message: "That request could not be read." });
    }
    // The database refused a write that breaks one of its rules.
    if (error.code === "23514" || error.code === "23505" || error.code === "23503") {
      return reply.code(422).send({ error: "invalid", message: "That change is not allowed." });
    }
    request.log.error({ error: error.constructor.name, route: request.routeOptions.url }, "request failed");
    return reply.code(500).send({ error: "server_error", message: "Something went wrong on the server." });
  });

  registerAuth(app);

  app.get("/up", { config: { public: true } }, async () => {
    await getPool().query("SELECT 1");
    return { status: "ok" };
  });

  accountRoutes(app);
  accountSecurityRoutes(app);
  uploadRoutes(app);
  entryRoutes(app);
  importRoutes(app);
  importReadRoutes(app);
  journalRoutes(app);
  lookBackRoutes(app);
  letterRoutes(app);
  chapterRoutes(app);
  decisionRoutes(app);
  wallRoutes(app);
  bookRoutes(app);
  listenRoutes(app);
  entityRoutes(app);
  actionRoutes(app);
  memoryRoutes(app);
  trackRoutes(app);
  registerWeb(app);

  return app;
}
