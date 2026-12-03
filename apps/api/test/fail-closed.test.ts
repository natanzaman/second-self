import type { FastifyInstance } from "fastify";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { resetConfig } from "../src/config";
import { buildApp } from "../src/http/app";
import { Client, createOwner } from "./support/helpers";

// The sign-in check fails closed: every route needs a signed-in owner unless
// its config says `public: true` or `tokenSigned: true`. The web app's files,
// its shell for screens, the front door and the health check are the public ones.

let web: string;
let server: FastifyInstance | null = null;

beforeAll(() => {
  web = mkdtempSync(path.join(os.tmpdir(), "second-self-web-"));
  writeFileSync(path.join(web, "index.html"), "<!doctype html><title>Second Self</title>");
  mkdirSync(path.join(web, "_expo", "static", "js"), { recursive: true });
  writeFileSync(path.join(web, "_expo", "static", "js", "app-abc.js"), "console.log('app')");
  writeFileSync(path.join(web, "favicon.ico"), "icon");
});

afterAll(() => rmSync(web, { recursive: true, force: true }));

afterEach(async () => {
  delete process.env.WEB_DIST;
  delete process.env.CORS_ORIGINS;
  resetConfig();
  await server?.close();
  server = null;
});

/** An app serving the stand-in web build, with one extra route registered the plain way. */
async function build(env: Record<string, string> = {}): Promise<{ api: Client; app: FastifyInstance }> {
  process.env.WEB_DIST = web;
  Object.assign(process.env, env);
  resetConfig();
  server = await buildApp();
  server.get("/internal/report", async () => ({ secret: "only for the owner" }));
  server.post("/internal/report", async () => ({ changed: true }));
  server.get("/api/plain", async () => ({ ok: true }));
  return { api: new Client(server), app: server };
}

describe("a route that does not say it is public", () => {
  test("needs a sign-in even outside /api/", async () => {
    const owner = await createOwner();
    const { api } = await build();

    const read = await api.get("/internal/report");
    expect([read.status, read.json?.error]).toEqual([401, "signed_out"]);
    expect((await api.post("/internal/report")).status).toBe(401);
    expect((await api.get("/%69nternal/report")).status).toBe(401);
    expect((await api.get("/api/plain")).status).toBe(401);

    await api.signIn(owner);
    expect((await api.get("/internal/report")).json).toEqual({ secret: "only for the owner" });
    expect((await api.post("/internal/report")).status).toBe(200);
    // A change still needs the CSRF token.
    expect((await api.post("/internal/report", {}, { csrf: false })).status).toBe(403);
  });
});

describe("what stays public", () => {
  test("the web app's files, its shell for screens, the front door and the health check", async () => {
    await createOwner();
    const { api } = await build();

    expect((await api.get("/up")).status).toBe(200);
    const front = await api.get("/");
    expect([front.status, front.raw.toString()]).toEqual([200, "<!doctype html><title>Second Self</title>"]);
    expect(front.headers["content-security-policy"]).toMatch("default-src 'self'"); // the shell keeps its headers
    const script = await api.get("/_expo/static/js/app-abc.js");
    expect([script.status, script.headers["cache-control"]]).toEqual([200, "public, max-age=31536000, immutable"]);
    expect((await api.get("/favicon.ico")).status).toBe(200);
    expect((await api.app.inject({ method: "HEAD", url: "/favicon.ico" })).statusCode).toBe(200);
    for (const screen of ["/today", "/entries/12", "/settings"]) {
      const shell = await api.get(screen);
      expect([screen, shell.status, shell.raw.toString()]).toEqual([screen, 200, "<!doctype html><title>Second Self</title>"]);
    }
    // A file that is not there is simply not found.
    expect((await api.get("/missing.js")).status).toBe(404);
    expect((await api.get("/session")).status).toBe(200); // a screen's address, not the API's
  });

  test("but an unknown address under /api/ answers 401 signed out and 404 signed in, however it is spelled", async () => {
    const owner = await createOwner();
    const { api } = await build();

    for (const url of ["/api/nothing", "/api/nothing.js", "/api/favicon.ico", "/%61pi/nothing", "/%61pi/nothing.js", "/api/_expo/static/js/app-abc.js"]) {
      expect([url, (await api.get(url)).status]).toEqual([url, 401]);
    }
    expect((await api.app.inject({ method: "HEAD", url: "/api/nothing" })).statusCode).toBe(401);
    expect((await api.post("/api/nothing")).status).toBe(401);

    await api.signIn(owner);
    for (const url of ["/api/nothing", "/api/nothing.js", "/%61pi/nothing"]) {
      expect([url, (await api.get(url)).status]).toEqual([url, 404]);
    }
  });

  test("a browser's preflight from an allowed origin is still answered", async () => {
    const { api } = await build({ CORS_ORIGINS: "http://localhost:8081" });
    const preflight = await api.app.inject({
      method: "OPTIONS",
      url: "/api/entries",
      headers: { origin: "http://localhost:8081", "access-control-request-method": "POST" },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("http://localhost:8081");
  });
});
