import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ai } from "../src/ai";
import { config, resetConfig } from "../src/config";
import { db } from "../src/db";
import { migrate } from "../src/db/migrate";
import { findFile } from "../src/domain/files";
import { buildApp } from "../src/http/app";
import { enqueueProcessing, pipelineHandlers, setQueue } from "../src/pipeline";
import { PgBossQueue } from "../src/pipeline/queue";
import { storage } from "../src/storage";
import { LocalStorage } from "../src/storage/local";
import { FakeSpeech } from "./support/fake-ai";
import { currentOtp } from "../src/auth/users";
import { Client, PASSWORD, client, count, createOwner, firstAsset, mediaEntry, process as runPipeline, reload, runsOf, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";

// What is new in the TypeScript backend, beyond the behaviour carried over from Rails.

describe("adopting a database the Rails app built", () => {
  // A scratch database named after the test database, so two checkouts running tests at once do not share it.
  const name = `${config().databaseUrl.match(/\/([A-Za-z0-9_]+)(\?|$)/)![1]}_migration_check`;
  const url = () => config().databaseUrl.replace(/\/[A-Za-z0-9_]+(\?|$)/, `/${name}$1`);
  const admin = () => new pg.Client({ connectionString: config().databaseUrl });

  const reset = async () => {
    const client = admin();
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS ${name}`);
    await client.query(`CREATE DATABASE ${name}`);
    await client.end();
  };
  beforeEach(reset);
  afterEach(async () => {
    const client = admin();
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS ${name}`);
    await client.end();
  });

  test("Active Storage rows become files with every key kept, times become instants, and Rails' own tables go", async () => {
    const pool = new pg.Pool({ connectionString: url() });
    try {
      // A database as Rails left it: the baseline schema, plus Active Storage, Solid Queue and Rails' bookkeeping.
      const baseline = readFileSync(path.join(import.meta.dirname, "../migrations/001_baseline.sql"), "utf8");
      await pool.query(baseline);
      await pool.query(`
        CREATE TABLE active_storage_blobs (id bigserial PRIMARY KEY, key varchar NOT NULL, filename varchar NOT NULL, content_type varchar, metadata text,
          service_name varchar NOT NULL, byte_size bigint NOT NULL, checksum varchar, created_at timestamp(6) NOT NULL);
        CREATE TABLE active_storage_attachments (id bigserial PRIMARY KEY, name varchar NOT NULL, record_type varchar NOT NULL, record_id bigint NOT NULL,
          blob_id bigint NOT NULL REFERENCES active_storage_blobs(id), created_at timestamp(6) NOT NULL);
        CREATE TABLE active_storage_variant_records (id bigserial PRIMARY KEY, blob_id bigint NOT NULL REFERENCES active_storage_blobs(id), variation_digest varchar NOT NULL);
        CREATE TABLE solid_queue_jobs (id bigserial PRIMARY KEY, queue_name varchar);
        CREATE TABLE solid_queue_ready_executions (id bigserial PRIMARY KEY, job_id bigint REFERENCES solid_queue_jobs(id));
        CREATE TABLE schema_migrations (version varchar PRIMARY KEY);
        CREATE TABLE ar_internal_metadata (key varchar PRIMARY KEY, value varchar);

        INSERT INTO entries (kind, occurred_on, occurred_at, created_at, updated_at) VALUES ('voice', '2026-11-20', '2026-11-20 09:30:00', '2026-11-28 08:15:00.123456', '2026-11-28 08:15:00.123456');
        INSERT INTO assets (entry_id, kind, created_at, updated_at) VALUES (1, 'audio', '2026-11-28 08:15:00', '2026-11-28 08:15:00');
        INSERT INTO active_storage_blobs (key, filename, content_type, service_name, byte_size, checksum, created_at) VALUES
          ('abcd1234efgh5678ijkl9012mnop', 'walk.webm', 'audio/webm', 'local', 299685, 'q1w2e3==', '2026-11-28 08:15:00'),
          ('zyxw9876vuts5432rqpo1098nmlk', 'audio-1.m4a', 'audio/mp4', 'local', 150000, null, '2026-11-28 08:15:05'),
          ('orphan00000000000000000000aa', 'never-attached.jpg', 'image/jpeg', 'local', 4096, 'zz==', '2026-11-28 08:16:00');
        INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) VALUES
          ('file', 'Asset', 1, 1, '2026-11-28 08:15:00'), ('audio_track', 'Asset', 1, 2, '2026-11-28 08:15:05');
      `);

      expect(await migrate(pool)).toEqual(["001_baseline", "002_typescript_port", "003_phase_two", "004_suggestion_core_memory", "005_reminder_settings", "006_vendor_transcripts", "007_entry_pipeline_chain", "008_entry_pipeline_step", "009_tracks", "010_backups", "011_track_nudges", "012_query_indexes", "013_undone_matches", "014_letters_chapters_decisions", "015_track_cues", "016_imports"]);
      expect(await migrate(pool)).toEqual([]); // and running it again changes nothing

      const files = (await pool.query("SELECT asset_id, role, key, filename, content_type, byte_size, checksum, created_at FROM files ORDER BY id")).rows;
      expect(files.map((file) => [file.asset_id, file.role, file.key, file.filename, file.content_type, file.byte_size, file.checksum])).toEqual([
        [1, "original", "abcd1234efgh5678ijkl9012mnop", "walk.webm", "audio/webm", 299685, "q1w2e3=="],
        [1, "audio_track", "zyxw9876vuts5432rqpo1098nmlk", "audio-1.m4a", "audio/mp4", 150000, null],
        [null, "original", "orphan00000000000000000000aa", "never-attached.jpg", "image/jpeg", 4096, "zz=="],
      ]);
      expect(files[0].created_at.toISOString()).toBe("2026-11-28T08:15:00.000Z");

      // What Rails stored as UTC wall-clock time is now the same instant, whatever the session's time zone.
      const entry = (await pool.query("SELECT occurred_on, occurred_at, created_at FROM entries")).rows[0];
      expect(entry.occurred_on).toBe("2026-11-20");
      expect(entry.occurred_at.toISOString()).toBe("2026-11-20T09:30:00.000Z");
      expect(entry.created_at.toISOString()).toBe("2026-11-28T08:15:00.123Z");

      const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((row) => row.tablename);
      // Rails' own tables are gone; phase 2's tables (003) sit beside the originals.
      expect(tables).toEqual([
        "assets", "backup_files", "backup_runs", "chapters", "core_memories", "decisions", "devices", "entities", "entries", "events", "evidence", "extracted_items", "files", "import_items", "imports", "letters", "level_changes", "links",
        "mentions", "migrations", "moments", "pipeline_runs", "reminders", "rulebooks", "sessions", "suggestions", "tasks", "track_days", "track_groups", "tracks", "transcripts", "undone_matches", "users",
        "vendor_transcripts",
      ]);
    } finally {
      await pool.end();
    }
  });

  test("a fresh database gets the same schema with no Rails tables to convert", async () => {
    const pool = new pg.Pool({ connectionString: url() });
    try {
      expect(await migrate(pool)).toEqual(["001_baseline", "002_typescript_port", "003_phase_two", "004_suggestion_core_memory", "005_reminder_settings", "006_vendor_transcripts", "007_entry_pipeline_chain", "008_entry_pipeline_step", "009_tracks", "010_backups", "011_track_nudges", "012_query_indexes", "013_undone_matches", "014_letters_chapters_decisions", "015_track_cues", "016_imports"]);
      const types = (await pool.query("SELECT DISTINCT data_type FROM information_schema.columns WHERE table_schema = 'public' AND data_type LIKE 'timestamp%'")).rows;
      expect(types).toEqual([{ data_type: "timestamp with time zone" }]);
      const fks = (await pool.query("SELECT count(*)::int AS count FROM pg_constraint WHERE contype = 'f' AND conname LIKE 'fk_rails_%'")).rows[0];
      expect(fks.count).toBe(13);
      // The owner's reminder settings: empty means the server's defaults.
      const settings = (
        await pool.query("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'users' AND column_name LIKE 'reminder_%' ORDER BY 1")
      ).rows;
      expect(settings).toEqual([
        { column_name: "reminder_max_nudges", data_type: "integer", is_nullable: "YES", column_default: null },
        { column_name: "reminder_nudge_minutes", data_type: "integer", is_nullable: "YES", column_default: null },
      ]);
    } finally {
      await pool.end();
    }
  });
});

describe("uploads", () => {
  let api: Client;
  const blob = (bytes: Buffer, type = "audio/mp4") => ({ blob: { filename: "note.m4a", byte_size: bytes.byteLength, content_type: type } });
  const put = (url: string, headers: Record<string, string>, payload: Buffer) => api.app.inject({ method: "PUT", url: new URL(url).pathname, headers, payload });

  beforeEach(async () => {
    api = await client();
    await api.signIn(await createOwner());
  });

  test("an entry cannot be made from an upload that never arrived", async () => {
    const data = readFileSync(mediaFiles.tone());
    const { signed_id } = (await api.post("/api/uploads", blob(data))).json;

    const refused = await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id }] });
    expect([refused.status, refused.json.message]).toEqual([422, "That upload did not arrive. Send the file again."]);
    expect(await count("entries")).toBe(0);
  });

  test("the bytes must be exactly what was announced", async () => {
    const data = readFileSync(mediaFiles.tone());
    const created = (await api.post("/api/uploads", blob(data))).json;
    const { url, headers } = created.direct_upload;

    expect((await put(url, headers, data.subarray(0, 100))).statusCode).toBe(422); // cut short
    expect((await put(url, { "content-type": "video/mp4" }, data)).statusCode).toBe(422); // not the announced type
    expect((await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id: created.signed_id }] })).status).toBe(422); // nothing was kept
    expect(await storage().stat((await db().selectFrom("files").select("key").executeTakeFirstOrThrow()).key)).toBeNull();

    expect((await put(url, headers, data)).statusCode).toBe(204);
    expect((await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id: created.signed_id }] })).status).toBe(201);
  });

  test("a checksum, when sent, is verified", async () => {
    const data = readFileSync(mediaFiles.tone());
    const wrong = (await api.post("/api/uploads", { blob: { ...blob(data).blob, checksum: createHash("md5").update("something else").digest("base64") } })).json;
    expect((await put(wrong.direct_upload.url, wrong.direct_upload.headers, data)).statusCode).toBe(422);

    const right = (await api.post("/api/uploads", { blob: { ...blob(data).blob, checksum: createHash("md5").update(data).digest("base64") } })).json;
    expect((await put(right.direct_upload.url, right.direct_upload.headers, data)).statusCode).toBe(204);
  });

  test("an upload can be attached once, and its link cannot be reused for another file", async () => {
    const signedId = await api.upload(mediaFiles.tone(), "audio/mp4");
    expect((await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id: signedId }] })).status).toBe(201);
    expect((await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id: signedId }] })).status).toBe(422);
    expect(await count("entries")).toBe(1);

    // A file link is not an upload link, and the other way round.
    const media = (await api.get(`/api/inputs/${(await db().selectFrom("assets").select("id").executeTakeFirstOrThrow()).id}/media/link`)).json.url;
    const fileToken = new URL(media).pathname.split("/")[3]!;
    expect((await api.app.inject({ method: "PUT", url: `/api/uploads/${fileToken}`, headers: { "content-type": "audio/mp4" }, payload: Buffer.from("x") })).statusCode).toBe(404);
  });

  test("once saved, a file cannot be written over through its upload link", async () => {
    const data = readFileSync(mediaFiles.tone());
    const created = (await api.post("/api/uploads", blob(data))).json;
    const { url, headers } = created.direct_upload;
    expect((await put(url, headers, data)).statusCode).toBe(204);
    expect((await put(url, headers, data)).statusCode).toBe(204); // a client that missed the reply may send it again

    expect((await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id: created.signed_id }] })).status).toBe(201);
    const replaced = await put(url, headers, Buffer.alloc(data.byteLength, 7));
    expect([replaced.statusCode, replaced.json().error]).toEqual([409, "already_saved"]);

    const { key } = await db().selectFrom("files").select("key").executeTakeFirstOrThrow();
    expect(readFileSync((storage() as LocalStorage).pathFor(key)).equals(data)).toBe(true); // raw is sacred
  });

  test("files land on disk in the layout Active Storage used", async () => {
    await api.upload(mediaFiles.tone(), "audio/mp4");
    const { key } = await db().selectFrom("files").select("key").executeTakeFirstOrThrow();
    expect(key).toMatch(/^[a-z0-9]{28}$/);
    const expected = path.join(config().storage.root, key.slice(0, 2), key.slice(2, 4), key);
    expect((storage() as LocalStorage).pathFor(key)).toBe(expected);
    expect(readFileSync(expected).equals(readFileSync(mediaFiles.tone()))).toBe(true);
  });
});

describe("private media links", () => {
  let api: Client;
  let inputId: number;
  const original = () => readFileSync(mediaFiles.tone());

  beforeEach(async () => {
    api = await client();
    await api.signIn(await createOwner());
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: new FakeSpeech([{ text: "Words.", start_ms: 0, end_ms: 900, confidence: 0.9 }]) }, () => runPipeline(entry));
    inputId = (await firstAsset(entry)).id;
  });

  const fetchLink = async (query = "") => (await api.get(`/api/inputs/${inputId}/media/link${query}`)).json as { url: string; expires_at: string };
  const read = (url: string, headers: Record<string, string> = {}) => api.app.inject({ method: "GET", url: new URL(url).pathname, headers });

  test("the link endpoint returns an absolute URL that expires in five minutes", async () => {
    const link = await fetchLink();
    expect(link.url).toMatch(/^http:\/\/localhost(:\d+)?\/api\/files\/[\w.-]+\/tone-2\.m4a$/);
    const remaining = new Date(link.expires_at).getTime() - Date.now();
    expect(remaining).toBeGreaterThan(4 * 60_000);
    expect(remaining).toBeLessThanOrEqual(5 * 60_000);

    const file = await read(link.url);
    expect([file.statusCode, file.headers["accept-ranges"], file.headers["cache-control"]]).toEqual([200, "bytes", "private, no-store"]);
    expect(file.headers["content-disposition"]).toMatch(/^inline; filename="tone-2\.m4a"/);
    expect(file.rawPayload.equals(original())).toBe(true);
  });

  test("a player can seek: Range requests return just those bytes", async () => {
    const { url } = await fetchLink();
    const size = original().byteLength;

    const middle = await read(url, { range: "bytes=100-199" });
    expect([middle.statusCode, middle.headers["content-range"], middle.headers["content-length"]]).toEqual([206, `bytes 100-199/${size}`, "100"]);
    expect(middle.rawPayload.equals(original().subarray(100, 200))).toBe(true);

    const tail = await read(url, { range: "bytes=-50" });
    expect([tail.statusCode, tail.headers["content-range"]]).toEqual([206, `bytes ${size - 50}-${size - 1}/${size}`]);
    expect(tail.rawPayload.equals(original().subarray(size - 50))).toBe(true);

    const open = await read(url, { range: `bytes=${size - 10}-` });
    expect(open.rawPayload.equals(original().subarray(size - 10))).toBe(true);

    const beyond = await read(url, { range: `bytes=${size + 5}-` });
    expect([beyond.statusCode, beyond.headers["content-range"]]).toEqual([416, `bytes */${size}`]);
  });

  test("a link stops working when it expires, and cannot be altered", async () => {
    const file = (await findFile(inputId, "original"))!;
    const expired = await storage().link(file.key, { filename: file.filename, contentType: file.content_type, disposition: "inline", baseUrl: "http://localhost", expiresIn: -1 });
    expect((await read(expired)).statusCode).toBe(404);

    const { url } = await fetchLink();
    const [body, signature] = new URL(url).pathname.split("/")[3]!.split(".");
    const forged = Buffer.from(JSON.stringify({ p: { key: file.key, filename: "x", type: "text/html", disposition: "inline" }, e: null })).toString("base64url");
    expect((await read(`http://localhost/api/files/${forged}.${signature}/x`)).statusCode).toBe(404);
    expect((await read(`http://localhost/api/files/${body}.${signature}/renamed.m4a`)).statusCode).toBe(200); // the name in the path is decoration
  });

  test("the seekable copy and the download are separate links to the right files", async () => {
    const detail = await api.entry((await db().selectFrom("assets").select("entry_id").where("id", "=", inputId).executeTakeFirstOrThrow()).entry_id);
    expect(detail.inputs[0]!.playback_url).toBe(`/api/inputs/${inputId}/media?track=audio`);

    const playback = await read((await fetchLink("?track=audio")).url);
    expect(playback.headers["content-type"]).toBe("audio/mp4");
    expect(playback.rawPayload.equals(original())).toBe(false); // the copy, not the original

    const download = await read((await fetchLink("?download=1")).url);
    expect(download.headers["content-disposition"]).toMatch(/^attachment; filename="tone-2\.m4a"/);
    expect(download.rawPayload.equals(original())).toBe(true);
  });
});

describe("the queue in Postgres", () => {
  test("pg-boss carries an entry through every pass", async () => {
    const boss = new PgBossQueue(config().databaseUrl, { concurrency: 1, pollingIntervalSeconds: 0.5 });
    setQueue(boss);
    try {
      await boss.work(pipelineHandlers());
      const entry = await textEntry("Written once. Processed by real jobs, stored in Postgres.");
      await enqueueProcessing(entry.id);

      const deadline = Date.now() + 25_000;
      while ((await reload(entry)).status !== "ready" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
      expect((await reload(entry)).status).toBe("ready");
      expect((await runsOf(entry)).map((run) => [run.pass, run.status])).toEqual([
        ["normalize", "succeeded"],
        ["segment", "succeeded"],
        ["extract", "skipped"],
        ["connect", "skipped"],
      ]);

      // The jobs really were rows in Postgres, one per pass.
      const pool = new pg.Pool({ connectionString: config().databaseUrl });
      const names = (await pool.query("SELECT name, state FROM pgboss.job WHERE name LIKE 'pipeline.%' ORDER BY created_on")).rows;
      await pool.end();
      expect(names.map((row) => row.name).slice(-6)).toEqual([
        "pipeline.normalize", "pipeline.segment", "pipeline.extract", "pipeline.resolve", "pipeline.connect", "pipeline.propose",
      ]);
      expect(names.slice(-6).every((row) => row.state === "completed")).toBe(true);
    } finally {
      await boss.stop();
    }
  }, 40_000);
});

describe("serving the web app", () => {
  let dist: string;

  beforeEach(() => {
    dist = mkdtempSync(path.join(os.tmpdir(), "web-dist-"));
    mkdirSync(path.join(dist, "_expo/static/js/web"), { recursive: true });
    writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>Second Self</title>");
    writeFileSync(path.join(dist, "_expo/static/js/web/entry-abc123.js"), "console.log('app')");
    writeFileSync(path.join(dist, "sw.js"), "// worker");
    writeFileSync(path.join(dist, "manifest.webmanifest"), "{}");
    process.env.WEB_DIST = dist;
    resetConfig();
  });

  afterEach(() => {
    delete process.env.WEB_DIST;
    resetConfig();
    rmSync(dist, { recursive: true, force: true });
  });

  test("screens get the shell uncached with its security headers; fingerprinted assets are cached for good", async () => {
    const app = await buildApp();
    try {
      for (const url of ["/", "/timeline", "/entries/12", "/search?q=sailing"]) {
        const shell = await app.inject({ method: "GET", url });
        expect([url, shell.statusCode, shell.headers["cache-control"]]).toEqual([url, 200, "no-cache"]);
        expect(shell.headers["content-type"]).toMatch("text/html");
        expect(shell.headers["content-security-policy"]).toMatch("script-src 'self'");
        expect(shell.headers["content-security-policy"]).toMatch("frame-ancestors 'none'");
        expect(shell.headers["referrer-policy"]).toBe("no-referrer");
        expect(shell.headers["permissions-policy"]).toBe("camera=(self), microphone=(self), geolocation=()");
        expect(shell.headers["x-content-type-options"]).toBe("nosniff");
        expect(shell.body).toMatch("Second Self");
      }

      const asset = await app.inject({ method: "GET", url: "/_expo/static/js/web/entry-abc123.js" });
      expect([asset.statusCode, asset.headers["cache-control"]]).toEqual([200, "public, max-age=31536000, immutable"]);
      const worker = await app.inject({ method: "GET", url: "/sw.js" });
      expect([worker.statusCode, worker.headers["cache-control"]]).toEqual([200, "no-cache"]);

      const head = await app.inject({ method: "HEAD", url: "/timeline" });
      expect([head.statusCode, head.headers["cache-control"]]).toEqual([200, "no-cache"]);
      expect((await app.inject({ method: "GET", url: "/missing.png" })).statusCode).toBe(404);
      expect((await app.inject({ method: "POST", url: "/timeline" })).statusCode).toBe(404);
      const api = await app.inject({ method: "GET", url: "/api/nothing-here" });
      // An unknown API path is never answered with the shell, and says nothing to a stranger.
      expect([api.statusCode, api.headers["content-type"]]).toEqual([401, "application/json; charset=utf-8"]);
      expect((await app.inject({ method: "GET", url: "/up" })).json()).toEqual({ status: "ok" });
    } finally {
      await app.close();
    }
  });

  test("a web app that has not been built does not break the API", async () => {
    process.env.WEB_DIST = path.join(dist, "does-not-exist");
    resetConfig();
    const app = await buildApp();
    try {
      const shell = await app.inject({ method: "GET", url: "/" });
      expect([shell.statusCode, shell.body]).toEqual([404, "The web app has not been built. Build apps/app for the web, or use its dev server."]);
      expect((await app.inject({ method: "GET", url: "/api/session" })).json().state).toBe("setup_required");
    } finally {
      await app.close();
    }
  });
});

describe("the log", () => {
  test("journal text, search text and file names never reach it", async () => {
    const lines: string[] = [];
    const app = await buildApp({ logStream: new Writable({ write: (chunk, _encoding, done) => (lines.push(chunk.toString()), done()) }) });
    try {
      const api = new Client(app);
      await api.signIn(await createOwner());
      const created = await api.post("/api/entries", { inputs: [{ text: "A secret about pomegranates." }] });
      await api.get("/api/search?q=pomegranates");
      await api.patch(`/api/inputs/${created.json.entry.inputs[0].id}/transcript`, { text: "ignored" });
      await api.upload(mediaFiles.tone(), "audio/mp4");
      await api.get("/api/files/not-a-token/private-file-name.m4a");

      const log = lines.join("");
      expect(lines.length).toBeGreaterThan(5);
      expect(log).toMatch('"route":"/api/search"');
      expect(log).toMatch('"route":"/api/entries"');
      for (const secret of ["pomegranates", "private-file-name", "owner@example.com", "correct horse", "tone-2"]) expect(log).not.toContain(secret);
    } finally {
      await app.close();
    }
  });
});

describe("a trusted second origin", () => {
  afterEach(() => {
    delete process.env.CORS_ORIGINS;
    resetConfig();
  });

  test("CORS_ORIGINS lets the web dev server call the API with its cookies, and nobody else", async () => {
    process.env.CORS_ORIGINS = "http://localhost:8081";
    resetConfig();
    const app = await buildApp();
    try {
      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/entries",
        headers: { origin: "http://localhost:8081", "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-csrf-token" },
      });
      expect([preflight.statusCode, preflight.headers["access-control-allow-origin"], preflight.headers["access-control-allow-credentials"]]).toEqual([204, "http://localhost:8081", "true"]);
      expect(String(preflight.headers["access-control-allow-headers"])).toMatch(/X-CSRF-Token/i);

      const stranger = await app.inject({ method: "OPTIONS", url: "/api/entries", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
      expect(stranger.headers["access-control-allow-origin"]).toBeUndefined();

      const api = new Client(app);
      await api.signIn(await createOwner());
      const fromDevServer = await api.post("/api/entries", { inputs: [{ text: "x" }] }, { headers: { origin: "http://localhost:8081", host: "localhost:3000" } });
      expect([fromDevServer.status, fromDevServer.headers["access-control-allow-origin"]]).toEqual([201, "http://localhost:8081"]);
      expect((await api.post("/api/entries", { inputs: [{ text: "x" }] }, { headers: { origin: "http://localhost:9999", host: "localhost:3000" } })).status).toBe(403);
    } finally {
      await app.close();
    }
  });
});

describe("in production", () => {
  const saved = { ...process.env };
  const production = (extra: Record<string, string> = {}) => {
    Object.assign(process.env, { NODE_ENV: "production", SECRET_KEY_BASE: "s".repeat(64), DATABASE_URL: config().databaseUrl, ...extra });
    resetConfig();
  };
  afterEach(() => {
    process.env = { ...saved };
    resetConfig();
  });

  test("plain HTTP is sent to HTTPS, cookies are Secure, and browsers are told to stay on HTTPS", async () => {
    production();
    const app = await buildApp();
    try {
      const plain = await app.inject({ method: "GET", url: "/api/session", headers: { host: "journal.example", "x-forwarded-proto": "http" } });
      expect([plain.statusCode, plain.headers.location]).toEqual([301, "https://journal.example/api/session"]);
      const posted = await app.inject({ method: "POST", url: "/api/session", headers: { host: "journal.example", "x-forwarded-proto": "http" }, payload: {} });
      expect([posted.statusCode, posted.json().error]).toEqual([403, "https_required"]);
      expect((await app.inject({ method: "GET", url: "/up", headers: { "x-forwarded-proto": "http" } })).statusCode).toBe(200); // the host's health check

      const secure = await app.inject({ method: "GET", url: "/api/session", headers: { host: "journal.example", "x-forwarded-proto": "https" } });
      expect(secure.statusCode).toBe(200);
      expect(secure.headers["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains");
      expect(secure.cookies[0]).toMatchObject({ name: "_second_self_csrf", secure: true, httpOnly: true, sameSite: "Strict" });
    } finally {
      await app.close();
    }
  });

  test("FORCE_SSL=false is the one switch for trying a production build on localhost", async () => {
    production({ FORCE_SSL: "false" });
    const app = await buildApp();
    try {
      const local = await app.inject({ method: "GET", url: "/api/session" });
      expect(local.statusCode).toBe(200);
      expect(local.headers["strict-transport-security"]).toBeUndefined();
      expect(local.cookies[0]!.secure).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  test("behind the proxy, sign-in guessing is limited however the client fills in X-Forwarded-For, and never keeps the owner out", async () => {
    production();
    const owner = await createOwner();
    const app = await buildApp();
    try {
      // As on Render: the client writes what it likes, Cloudflare appends the address it saw,
      // two of Render's proxies append theirs, and the last one connects to the server.
      // Token sessions (the iPhone app's) need no CSRF token, so these are the requests an attacker would make.
      const attempt = (spoofed: string, seen: string, body: Record<string, string>) =>
        app.inject({
          method: "POST",
          url: "/api/session",
          remoteAddress: "10.0.0.3",
          headers: { host: "journal.example", "x-forwarded-proto": "https", "x-forwarded-for": `${spoofed}, ${seen}, 172.70.0.1, 10.0.0.2` },
          payload: { ...body, session: "token" },
        });
      const wrong = { email: owner.user.email, password: "nope nope nope" };

      // One machine, a new spoofed address each time: held to the per-address limit.
      const statuses: number[] = [];
      for (let n = 0; n < 20; n += 1) statuses.push((await attempt(`203.0.113.${n}`, "198.51.100.1", wrong)).statusCode);
      expect(statuses.filter((status) => status === 401)).toHaveLength(8);
      expect(statuses.slice(8).every((status) => status === 429)).toBe(true);

      // Many machines: once failures from everywhere add up, every failure gets the same reply...
      for (let n = 0; n < 60; n += 1) await attempt("203.0.113.1", `198.51.${100 + Math.floor(n / 4)}.9`, wrong);
      const right = () => ({ email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret) });
      const passwordOnly = await attempt("203.0.113.1", "192.0.2.50", { email: owner.user.email, password: PASSWORD });
      expect([passwordOnly.statusCode, passwordOnly.json().error]).toEqual([429, "guarded"]);
      // ...but the owner, from an address of their own with the password and the code, signs in at once.
      expect((await attempt("203.0.113.1", "192.0.2.7", right())).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  test("behind the proxy, setup attempts are limited however the client fills in X-Forwarded-For", async () => {
    production({ SETUP_TOKEN: "the-real-token" });
    const app = await buildApp();
    try {
      const statuses: number[] = [];
      for (let n = 0; n < 60; n += 1) {
        const reply = await app.inject({
          method: "POST",
          url: "/api/setup",
          headers: { host: "journal.example", "x-forwarded-proto": "https", "x-forwarded-for": `203.0.113.${n}` },
          payload: { setup_token: `guess-${n}`, email: "me@example.com", password: PASSWORD, session: "token" },
        });
        statuses.push(reply.statusCode);
      }
      expect(statuses).toContain(429);
      expect(statuses.filter((status) => status === 403).length).toBeLessThanOrEqual(30);
    } finally {
      await app.close();
    }
  });

  test("the server will not start without its secret or its database", async () => {
    const { loadConfig } = await import("../src/config");
    expect(() => loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x/y" })).toThrow("SECRET_KEY_BASE must be set in production.");
    expect(() => loadConfig({ NODE_ENV: "production", SECRET_KEY_BASE: "s" })).toThrow("DATABASE_URL must be set in production.");
    // Tests never follow DATABASE_URL, so they cannot be pointed at real data by accident.
    expect(loadConfig({ NODE_ENV: "test", DATABASE_URL: "postgres://prod/journal" }).databaseUrl).toMatch("second_self_api_test");
  });
});

describe("a local database named without a host", () => {
  test("uses the socket folder of the platform it runs on, unless PGHOST names one", async () => {
    const { localDatabaseUrl } = await import("../src/config");
    const env = { PGUSER: "natan" };
    // Homebrew Postgres and Postgres.app put the socket in /tmp; Linux packages use /var/run/postgresql.
    expect(localDatabaseUrl("postgres:///journal", env, "darwin")).toBe("postgres://natan@/journal?host=/tmp");
    expect(localDatabaseUrl("postgres:///journal", env, "linux")).toBe("postgres://natan@/journal?host=/var/run/postgresql");
    expect(localDatabaseUrl("postgres:///journal", { ...env, PGHOST: "/somewhere" }, "darwin")).toBe("postgres://natan@/journal?host=/somewhere");
    // A URL that names its host is left alone.
    expect(localDatabaseUrl("postgres://db.example/journal", env, "darwin")).toBe("postgres://db.example/journal");
    // The server's own configuration follows the platform it is running on.
    const { loadConfig } = await import("../src/config");
    const folder = process.platform === "darwin" ? "/tmp" : "/var/run/postgresql";
    expect(loadConfig({ NODE_ENV: "development", PGUSER: "natan" }).databaseUrl).toBe(
      `postgres://natan@/second_self_development?host=${folder}`,
    );
  });
});
