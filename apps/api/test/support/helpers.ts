import type { Entry, EntryKind, InputKind } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { confirmSecondFactor, createUser, currentOtp, findUser, startSecondFactor } from "../../src/auth/users";
import { randomKey } from "../../src/crypto";
import { db } from "../../src/db";
import type { AssetRow, EntryRow, MomentRow, PipelineRunRow, TranscriptRow, User } from "../../src/db/schema";
import { buildApp } from "../../src/http/app";
import { enqueueProcessing, type ProcessOptions } from "../../src/pipeline";
import { storage } from "../../src/storage";
import { queue } from "./setup";

// --- building a journal directly ------------------------------------------------

/** Today, for tests about suggestions: an entry two weeks old proposes nothing. */
export const today = () => new Date().toISOString().slice(0, 10);

export async function textEntry(body: string, occurredOn = "2026-11-27"): Promise<EntryRow> {
  const entry = await db().insertInto("entries").values({ kind: "text", origin: "live", occurred_on: occurredOn }).returningAll().executeTakeFirstOrThrow();
  await db().insertInto("assets").values({ entry_id: entry.id, kind: "text", body }).execute();
  return entry;
}

export async function addAsset(entry: EntryRow, values: { kind: InputKind; body?: string; role?: string; position?: number }): Promise<AssetRow> {
  return db().insertInto("assets").values({ entry_id: entry.id, ...values }).returningAll().executeTakeFirstOrThrow();
}

export async function attachFile(asset: AssetRow, file: string, contentType: string): Promise<void> {
  const key = randomKey();
  await storage().put(key, file, contentType);
  await db()
    .insertInto("files")
    .values({ asset_id: asset.id, role: "original", key, filename: path.basename(file), content_type: contentType, byte_size: statSync(file).size, checksum: createHash("md5").update(readFileSync(file)).digest("base64") })
    .execute();
}

export async function mediaEntry(kind: InputKind, file: string, contentType: string, entryKind: EntryKind): Promise<EntryRow> {
  const entry = await db().insertInto("entries").values({ kind: entryKind, origin: "live", occurred_on: "2026-11-27" }).returningAll().executeTakeFirstOrThrow();
  await attachFile(await addAsset(entry, { kind }), file, contentType);
  return entry;
}

// --- running the pipeline -------------------------------------------------------

/**
 * Queues the entry's passes and runs every job to completion. If a job threw
 * (a provider outage), its error is thrown here and the job is left waiting on
 * its retry, as it would be in the real queue.
 */
export async function process(entry: Pick<EntryRow, "id">, options: ProcessOptions = {}): Promise<EntryRow> {
  await enqueueProcessing(entry.id, options);
  await queue.drain();
  if (queue.errors.length > 0) throw queue.errors[0];
  return reload(entry);
}

/** Runs whatever the API queued. */
export async function performJobs(): Promise<void> {
  await queue.drain();
  if (queue.errors.length > 0) throw queue.errors[0];
}

export async function reload(entry: Pick<EntryRow, "id">): Promise<EntryRow> {
  return db().selectFrom("entries").selectAll().where("id", "=", entry.id).executeTakeFirstOrThrow();
}

export async function assetsOf(entry: Pick<EntryRow, "id">): Promise<AssetRow[]> {
  return db().selectFrom("assets").selectAll().where("entry_id", "=", entry.id).orderBy("position").orderBy("id").execute();
}

export async function firstAsset(entry: Pick<EntryRow, "id">): Promise<AssetRow> {
  return (await assetsOf(entry))[0]!;
}

export async function currentTranscriptOf(asset: Pick<AssetRow, "id">): Promise<TranscriptRow> {
  return db().selectFrom("transcripts").selectAll().where("asset_id", "=", asset.id).where("current", "=", true).executeTakeFirstOrThrow();
}

/** The entry's live moments, in input order. */
export async function activeMoments(entry: Pick<EntryRow, "id">): Promise<MomentRow[]> {
  return db()
    .selectFrom("moments")
    .innerJoin("assets", "assets.id", "moments.asset_id")
    .selectAll("moments")
    .where("moments.entry_id", "=", entry.id)
    .where("moments.active", "=", true)
    .orderBy("assets.position")
    .orderBy("assets.id")
    .orderBy("moments.position")
    .execute();
}

export async function runsOf(entry: Pick<EntryRow, "id">, pass?: string): Promise<PipelineRunRow[]> {
  let scope = db().selectFrom("pipeline_runs").selectAll().where("entry_id", "=", entry.id);
  if (pass) scope = scope.where("pass", "=", pass);
  return scope.orderBy("id").execute();
}

export async function count(table: "entries" | "assets" | "moments" | "transcripts" | "users" | "files" | "sessions" | "pipeline_runs"): Promise<number> {
  const row = await db().selectFrom(table).select((eb) => eb.fn.countAll<string>().as("count")).executeTakeFirstOrThrow();
  return Number(row.count);
}

// --- talking to the API -----------------------------------------------------------

export const PASSWORD = "correct horse battery staple";

export interface Owner {
  user: User;
  secret: string;
}

export async function createOwner(email = "owner@example.com"): Promise<Owner> {
  const user = await createUser(email, PASSWORD);
  const secret = await startSecondFactor(user);
  await confirmSecondFactor(user);
  return { user: (await findUser(user.id))!, secret };
}

export interface ApiResponse<T = any> {
  status: number;
  json: T;
  headers: Record<string, string | string[] | number | undefined>;
  raw: Buffer;
}

interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  /** Send the CSRF token the way the web app does. Default true. */
  csrf?: boolean;
  payload?: Buffer;
}

/** A browser-like client: keeps cookies, and echoes the CSRF token on changes. */
export class Client {
  cookies = new Map<string, string>();
  csrfToken = "";
  /** Set to act as the iPhone app: sent as a bearer token, and no cookies are kept. */
  bearer: string | null = null;

  constructor(readonly app: FastifyInstance) {}

  async request<T = any>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const sendsCsrf = method !== "GET" && options.csrf !== false && !this.bearer;
    // Like the web app, learn the CSRF token (and get its cookie) before the first change.
    if (sendsCsrf && !this.csrfToken) await this.request("GET", "/api/session");

    const headers: Record<string, string> = { ...options.headers };
    if (this.bearer) headers.authorization = `Bearer ${this.bearer}`;
    else if (this.cookies.size > 0) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    if (sendsCsrf) headers["x-csrf-token"] = this.csrfToken;

    const response = await this.app.inject({
      method,
      url,
      headers,
      ...(options.payload ? { payload: options.payload } : options.body !== undefined ? { payload: options.body as object } : {}),
    });

    if (!this.bearer) {
      for (const cookie of response.cookies) {
        if (cookie.value === "" || (cookie.expires && cookie.expires.getTime() < Date.now())) this.cookies.delete(cookie.name);
        else this.cookies.set(cookie.name, cookie.value);
      }
    }
    let json: any = null;
    try {
      json = JSON.parse(response.body);
    } catch {
      // not JSON
    }
    if (json && typeof json.csrf_token === "string" && json.csrf_token) this.csrfToken = json.csrf_token;
    return { status: response.statusCode, json, headers: response.headers, raw: response.rawPayload };
  }

  get<T = any>(url: string, options?: RequestOptions) {
    return this.request<T>("GET", url, options);
  }
  post<T = any>(url: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>("POST", url, { ...options, body: body ?? {} });
  }
  patch<T = any>(url: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>("PATCH", url, { ...options, body: body ?? {} });
  }
  delete<T = any>(url: string, options?: RequestOptions) {
    return this.request<T>("DELETE", url, options);
  }

  async signIn(owner: Owner): Promise<void> {
    const response = await this.post("/api/session", { email: owner.user.email, password: PASSWORD, otp: currentOtp(owner.secret) });
    expect(response.status).toBe(200);
  }

  /** Uploads a file the way the apps do: ask where to put it, then PUT the bytes. */
  async upload(file: string, contentType: string): Promise<string> {
    const data = readFileSync(file);
    const created = await this.post("/api/uploads", { blob: { filename: path.basename(file), byte_size: data.byteLength, content_type: contentType } });
    expect(created.status).toBe(201);

    const target = new URL(created.json.direct_upload.url);
    // The upload itself carries no session and no CSRF token: only its signed URL.
    const put = await this.app.inject({ method: "PUT", url: target.pathname, headers: created.json.direct_upload.headers, payload: data });
    expect(put.statusCode).toBe(204);
    return created.json.signed_id;
  }

  async entry(id: number): Promise<Entry> {
    return (await this.get(`/api/entries/${id}`)).json.entry;
  }
}

let shared: FastifyInstance | null = null;

/** One app instance for the whole test file. */
export async function app(): Promise<FastifyInstance> {
  shared ??= await buildApp();
  return shared;
}

export async function client(): Promise<Client> {
  return new Client(await app());
}
