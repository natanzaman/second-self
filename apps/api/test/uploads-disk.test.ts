import fs, { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { config, loadConfig } from "../src/config";
import { db } from "../src/db";
import { storage } from "../src/storage";
import { LocalStorage } from "../src/storage/local";
import { S3Storage } from "../src/storage/s3";
import { type Client, addAsset, client, createOwner, textEntry } from "./support/helpers";

// What the local disk driver promises: a 204 means the bytes are safe on disk,
// a saved original is never replaced, and a file opens whatever it is called.

let api: Client;
const local = () => storage() as LocalStorage;
const NAMES = ["日記.jpg", "Screenshot 2026-12-01 at 9.41.00\u202fAM.png", "tab\there.png", "quo\"te\\back.png", "cut\ud83d.png"];

beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
});

afterEach(() => vi.restoreAllMocks());

/** Announces an upload of `size` bytes; `send` PUTs a body to its link. */
async function announce(size: number) {
  const created = (await api.post("/api/uploads", { blob: { filename: "a.m4a", byte_size: size, content_type: "audio/mp4" } })).json;
  const { key } = await db().selectFrom("files").select("key").orderBy("id", "desc").executeTakeFirstOrThrow();
  const url = new URL(created.direct_upload.url).pathname;
  const send = (payload: Buffer | Readable) => api.app.inject({ method: "PUT", url, headers: { "content-type": "audio/mp4" }, payload });
  return { key, url, target: local().pathFor(key), signedId: created.signed_id as string, send };
}

/** Everything on the disk under the storage root, files only. */
const onDisk = () =>
  existsSync(config().storage.root)
    ? readdirSync(config().storage.root, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => item.name)
    : [];

const eventually = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((done) => setTimeout(done, 10));
  expect(check()).toBe(true);
};

/** Where FileHandle.sync lives, to watch or fail it: folders are synced through a FileHandle. */
async function handlePrototype(): Promise<{ sync(): Promise<void> }> {
  const handle = await open(process.execPath, "r");
  await handle.close();
  return Object.getPrototypeOf(handle);
}

describe("file names in links", () => {
  test("a file opens whatever its name holds", async () => {
    const file = await announce(4);
    expect((await file.send(Buffer.from("data"))).statusCode).toBe(204);
    for (const name of NAMES) {
      const link = await local().link(file.key, { filename: name, contentType: "image/png", disposition: "inline", baseUrl: "http://localhost" });
      const opened = await api.app.inject({ method: "GET", url: new URL(link).pathname });
      expect([name, opened.statusCode, opened.body]).toEqual([name, 200, "data"]);
      const header = String(opened.headers["content-disposition"]);
      expect(header).toMatch(/^inline; filename="[\x20-\x7e]+"; filename\*=UTF-8''[\x21-\x7e]+$/);
      expect(decodeURIComponent(header.split("UTF-8''")[1]!)).toBe(name.toWellFormed());
    }
  });

  test("a bucket link asks for the same safe header", async () => {
    const bucket = new S3Storage(
      loadConfig({ NODE_ENV: "test", S3_BUCKET: "b", S3_ENDPOINT: "http://127.0.0.1:9", S3_ACCESS_KEY_ID: "fake", S3_SECRET_ACCESS_KEY: "fake" }).storage,
    );
    for (const name of NAMES) {
      const link = await bucket.link("abcdefgh", { filename: name, contentType: "image/png", disposition: "inline", baseUrl: "" });
      expect(new URL(link).searchParams.get("response-content-disposition")).toMatch(/^inline; filename="[^"\\\x00-\x1f\x7f-\uffff]+"; filename\*=UTF-8''[\x21-\x7e]+$/);
    }
  });
});

describe("a 204 means the bytes are on the disk", () => {
  test("the file is synced before it gets its name, and its folders before the reply", async () => {
    const file = await announce(4);
    const steps: string[] = [];
    const fsync = fs.fsync;
    vi.spyOn(fs, "fsync").mockImplementation(((fd: number, done: (error: Error | null) => void) => {
      steps.push(`file, named: ${existsSync(file.target)}`);
      fsync(fd, done);
    }) as typeof fs.fsync);
    vi.spyOn(await handlePrototype(), "sync").mockImplementation(async () => void steps.push(`folder, named: ${existsSync(file.target)}`));
    expect((await file.send(Buffer.from("data"))).statusCode).toBe(204);
    // The key's folder, the one above it, and the storage root: either of the first two may be new.
    expect(steps).toEqual(["file, named: false", "folder, named: true", "folder, named: true", "folder, named: true"]);
  });

  test("a file sync that fails is an error, and leaves nothing behind", async () => {
    const file = await announce(4);
    vi.spyOn(fs, "fsync").mockImplementation(((_fd: number, done: (error: Error | null) => void) => done(Object.assign(new Error("EIO"), { code: "EIO" }))) as typeof fs.fsync);
    expect((await file.send(Buffer.from("data"))).statusCode).toBe(500);
    expect(onDisk()).toEqual([]);
  });

  test("a folder sync that fails is an error, and leaves nothing behind", async () => {
    const file = await announce(4);
    vi.spyOn(await handlePrototype(), "sync").mockRejectedValue(Object.assign(new Error("EIO"), { code: "EIO" }));
    expect((await file.send(Buffer.from("data"))).statusCode).toBe(500);
    expect(onDisk()).toEqual([]);
  });
});

describe("a slow second send", () => {
  test("cannot replace the file once the first one is saved", async () => {
    const file = await announce(4);
    const slow = new Readable({ read() {} });
    const second = file.send(slow);
    slow.push("ev");
    await eventually(() => onDisk().some((name) => name.endsWith(".part")));

    expect((await file.send(Buffer.from("good"))).statusCode).toBe(204);
    expect((await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id: file.signedId }] })).status).toBe(201);

    slow.push("il");
    slow.push(null);
    expect((await second).statusCode).toBe(204);
    expect(readFileSync(file.target, "utf8")).toBe("good"); // raw is sacred
    expect(onDisk()).toEqual([file.key]);
  });

  test("replaces a short leftover only while no entry has the file", async () => {
    for (const attached of [false, true]) {
      const file = await announce(4);
      mkdirSync(path.dirname(file.target), { recursive: true });
      writeFileSync(file.target, "go");
      const slow = new Readable({ read() {} });
      const sending = file.send(slow);
      slow.push("go");
      await eventually(() => onDisk().some((name) => name.endsWith(".part")));
      if (attached) {
        const asset = await addAsset(await textEntry("Has a file."), { kind: "audio" });
        await db().updateTable("files").set({ asset_id: asset.id }).where("key", "=", file.key).execute();
      }
      slow.push("od");
      slow.push(null);
      expect([attached, (await sending).statusCode, readFileSync(file.target, "utf8")]).toEqual(attached ? [true, 409, "go"] : [false, 204, "good"]);
      expect(onDisk().filter((name) => name.endsWith(".part"))).toEqual([]);
    }
  });
});

describe("more bytes than announced", () => {
  test("are refused as soon as they pass the size, without waiting for the rest", async () => {
    const file = await announce(4);
    await api.app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const request = http.request({ host: "127.0.0.1", port: (api.app.server.address() as AddressInfo).port, method: "PUT", path: file.url, headers: { "content-type": "audio/mp4" } });
      // The client never ends its request: only a server that stops by itself answers.
      const answered = new Promise<unknown>((resolve) => {
        request.on("response", (response) => resolve(response.resume().statusCode));
        request.on("error", resolve);
        setTimeout(() => resolve("still reading"), 2000);
      });
      request.write("data and more");
      expect(await answered).toBe(422);
      request.destroy();
      expect(onDisk()).toEqual([]);
    } finally {
      api.app.server.closeAllConnections();
      await api.app.close();
    }
  });
});
