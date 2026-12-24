import type { FastifyInstance } from "fastify";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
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

// The web build leaves .br and .gz siblings next to its text files.
describe("the web app's compressed files", () => {
  const PAGE = "<!doctype html><title>Second Self</title>";
  const SCRIPT = "console.log('app')";
  const SCRIPT_URL = "/_expo/static/js/app-abc.js";
  const FORMS = [
    ["index.html", PAGE],
    [path.join("_expo", "static", "js", "app-abc.js"), SCRIPT],
  ] as const;
  const get = (app: FastifyInstance, url: string, headers: Record<string, string> = {}, method: "GET" | "HEAD" = "GET") => app.inject({ method, url, headers });

  beforeEach(() => {
    for (const [file, text] of FORMS) {
      writeFileSync(path.join(web, `${file}.br`), brotliCompressSync(text));
      writeFileSync(path.join(web, `${file}.gz`), gzipSync(text));
    }
  });
  afterEach(() => {
    for (const [file] of FORMS) for (const form of ["br", "gz"]) rmSync(path.join(web, `${file}.${form}`), { force: true });
  });

  test("go to a browser that takes them, with every header the plain file has", async () => {
    const { app } = await build();
    const same = ["cache-control", "content-type", "content-security-policy", "referrer-policy", "permissions-policy", "vary"];

    for (const [url, text] of [["/", PAGE], ["/today", PAGE], ["/index.html", PAGE], [SCRIPT_URL, SCRIPT]] as const) {
      const plain = await get(app, url);
      expect([url, plain.statusCode, plain.headers["content-encoding"], plain.body]).toEqual([url, 200, undefined, text]);
      expect(plain.headers.vary).toMatch(/accept-encoding/i);
      expect(plain.headers["cache-control"]).toBe(url === SCRIPT_URL ? "public, max-age=31536000, immutable" : "no-cache");
      expect(plain.headers["content-type"]).toMatch(url === SCRIPT_URL ? "javascript" : "text/html");
      if (url !== SCRIPT_URL) for (const header of ["content-security-policy", "referrer-policy", "permissions-policy"]) expect(plain.headers[header]).toBeTruthy();

      for (const [accept, encoding, open] of [["gzip, deflate, br, zstd", "br", brotliDecompressSync], ["gzip", "gzip", gunzipSync]] as const) {
        const packed = await get(app, url, { "accept-encoding": accept });
        expect([url, packed.statusCode, packed.headers["content-encoding"]]).toEqual([url, 200, encoding]);
        expect(open(packed.rawPayload).toString()).toBe(text);
        expect(same.map((header) => packed.headers[header])).toEqual(same.map((header) => plain.headers[header]));
        // Two forms of one address must not pass for each other in a cache.
        expect(packed.headers.etag).not.toBe(plain.headers.etag);
      }
    }
  });

  test("answer HEAD, ranges and an unchanged copy as the plain file does", async () => {
    const { app } = await build();
    const br = { "accept-encoding": "br" };
    const whole = brotliCompressSync(SCRIPT);

    const head = await get(app, SCRIPT_URL, br, "HEAD");
    expect([head.statusCode, head.headers["content-encoding"], head.headers["content-length"], head.body]).toEqual([200, "br", String(whole.length), ""]);
    expect((await get(app, "/", br, "HEAD")).headers["content-encoding"]).toBe("br");

    const part = await get(app, SCRIPT_URL, { range: "bytes=0-6" });
    expect([part.statusCode, part.headers["content-range"], part.body]).toEqual([206, `bytes 0-6/${SCRIPT.length}`, SCRIPT.slice(0, 7)]);
    const packedPart = await get(app, SCRIPT_URL, { ...br, range: "bytes=0-6" });
    expect([packedPart.statusCode, packedPart.headers["content-range"], packedPart.headers["content-encoding"]]).toEqual([206, `bytes 0-6/${whole.length}`, "br"]);
    expect(packedPart.rawPayload.equals(whole.subarray(0, 7))).toBe(true);

    expect((await get(app, SCRIPT_URL, { ...br, "if-none-match": String(head.headers.etag) })).statusCode).toBe(304);
  });

  test("may be missing: the next form, then the plain file, is sent", async () => {
    unlinkSync(path.join(web, "index.html.br"));
    const { app } = await build();
    const next = await get(app, "/", { "accept-encoding": "gzip, br" });
    expect([next.statusCode, next.headers["content-encoding"], gunzipSync(next.rawPayload).toString()]).toEqual([200, "gzip", PAGE]);

    const icon = await get(app, "/favicon.ico", { "accept-encoding": "gzip, br" });
    expect([icon.statusCode, icon.headers["content-encoding"], icon.body]).toEqual([200, undefined, "icon"]);
    expect((await get(app, "/missing.js", { "accept-encoding": "gzip, br" })).statusCode).toBe(404);
  });

  test("open nothing else: an unknown /api/ address and a plain route still need a sign-in", async () => {
    const { app } = await build();
    for (const url of ["/api/nothing.js", "/api/nothing.js.br", `/api${SCRIPT_URL}.br`, "/internal/report"]) {
      expect([url, (await get(app, url, { "accept-encoding": "br" })).statusCode]).toEqual([url, 401]);
    }
  });
});
