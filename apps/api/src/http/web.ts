import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "../config";
import { notFound } from "../errors";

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
    app.register(fastifyStatic, {
      root,
      index: false,
      cacheControl: false,
      setHeaders(response, file) {
        const fingerprinted = FINGERPRINTED.test(file.replace(/\\/g, "/")) && !file.endsWith(".html");
        response.header("Cache-Control", fingerprinted ? "public, max-age=31536000, immutable" : "no-cache");
        if (file.endsWith(".html")) {
          response.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
          response.header("Referrer-Policy", "no-referrer");
          response.header("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
        }
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    const pathname = request.url.split("?")[0]!;
    const screen = request.method === "GET" && !pathname.startsWith("/api/") && path.extname(pathname) === "";
    if (!screen) throw notFound();

    if (!built()) {
      return reply.code(404).type("text/plain").send("The web app has not been built. Build apps/app for the web, or use its dev server.");
    }
    return reply.sendFile("index.html", root);
  });
}
