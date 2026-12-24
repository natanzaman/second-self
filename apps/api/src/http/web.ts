import fastifyStatic, { type FastifyStaticOptions } from "@fastify/static";
import type { FastifyInstance, FastifyReply } from "fastify";
import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "../config";
import { notFound } from "../errors";
import { isApiAddress } from "./auth";

// The API also serves the built web app. Every path that is not a file or an
// API route is one of the app's screens and gets its shell.

// Scripts and styles only ever come from this origin. Images, media and uploads
// may also go to the storage bucket, whose host varies, so those allow https.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' blob: data: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self' https:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/** Files whose names carry a hash of their content can be cached forever. */
const FINGERPRINTED = /\/(_expo\/static|assets)\//;

export function registerWeb(app: FastifyInstance): void {
  const root = config().webDist;
  const built = () => existsSync(path.join(root, "index.html"));

  if (existsSync(root)) {
    const files: FastifyStaticOptions = {
      root,
      index: false,
      cacheControl: false,
      // The build leaves .br and .gz siblings next to its text files
      // (apps/app/scripts/finish-web-export.mjs). A browser that takes one gets
      // it, under the plain file's type; a file without any is sent as it is.
      preCompressed: true,
      setHeaders(response, sent) {
        // The headers follow from the file, whichever form of it is sent.
        const file = sent.replace(/\.(br|gz)$/, "");
        const fingerprinted = FINGERPRINTED.test(file.replace(/\\/g, "/")) && !file.endsWith(".html");
        response.header("Cache-Control", fingerprinted ? "public, max-age=31536000, immutable" : "no-cache");
        if (file.endsWith(".html")) {
          response.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
          response.header("Referrer-Policy", "no-referrer");
          response.header("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
        }
      },
    };
    // reply.sendFile, for the shell below. Serves nothing by itself.
    app.register(fastifyStatic, { ...files, serve: false });
    // The built files are public: they hold no journal content. Routes need a
    // sign-in unless they say otherwise, so every route the plugin adds is
    // marked, inside a scope of its own so the mark reaches nothing else.
    app.register(async (scope) => {
      scope.addHook("onRoute", (route) => {
        route.config = { ...route.config, public: true };
      });
      await scope.register(fastifyStatic, { ...files, decorateReply: false });
    });
  }

  const shell = async (reply: FastifyReply) => {
    if (!built()) {
      return reply.code(404).type("text/plain").send("The web app has not been built. Build apps/app for the web, or use its dev server.");
    }
    return reply.sendFile("index.html", root);
  };

  // The static file handler refuses a bare directory, so the front door is answered here.
  app.get("/", { config: { public: true } }, async (_request, reply) => shell(reply));

  // Public (src/http/auth.ts counts the not-found handler so), since it only
  // ever serves the shell or "not found". An address under /api/ that lands
  // here still needs a sign-in, so it answers 401 signed out and 404 signed in.
  app.setNotFoundHandler(async (request, reply) => {
    const pathname = request.url.split("?")[0]!;
    const screen = (request.method === "GET" || request.method === "HEAD") && !isApiAddress(request.url) && path.extname(pathname) === "";
    if (!screen) throw notFound();
    return shell(reply);
  });
}
