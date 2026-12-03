import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { config } from "../src/config";
import { db } from "../src/db";
import { createUpload } from "../src/domain/files";
import { UPLOAD_CLEANUP_CRON, sweepAbandonedUploads } from "../src/domain/upload-cleanup";
import { storage } from "../src/storage";
import { LocalStorage } from "../src/storage/local";
import { textEntry } from "./support/helpers";

// Uploads that can never become an entry are cleared away. Anything whose
// bytes fully landed is kept, however old: the phone's outbox may hold its
// signed id for days before the entry is made.

const HOUR = 60 * 60 * 1000;
const local = () => storage() as LocalStorage;

async function upload(bytes: number, hoursAgo: number, landed: "none" | "whole" | "short") {
  const file = await createUpload({ filename: "clip.m4a", byte_size: bytes, content_type: "audio/mp4" });
  await db().updateTable("files").set({ created_at: new Date(Date.now() - hoursAgo * HOUR) }).where("id", "=", file.id).execute();
  if (landed !== "none") {
    const target = local().pathFor(file.key);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.alloc(landed === "whole" ? bytes : bytes - 3, 7));
  }
  return file;
}

const rowExists = async (id: number) => !!(await db().selectFrom("files").select("id").where("id", "=", id).executeTakeFirst());

describe("clearing away abandoned uploads", () => {
  test("only an upload that never landed, or landed short, and can no longer be sent is removed", async () => {
    const neverSent = await upload(10, 72, "none");
    const shortAndOld = await upload(10, 72, "short");
    const wholeAndOld = await upload(10, 24 * 30, "whole"); // in an outbox for a month: kept
    const stillSending = await upload(10, 2, "none"); // its upload link still works
    const shortButRecent = await upload(10, 2, "short");
    const entry = await textEntry("Has a file.");
    const asset = await db().selectFrom("assets").select("id").where("entry_id", "=", entry.id).executeTakeFirstOrThrow();
    const attached = await upload(10, 72, "none");
    await db().updateTable("files").set({ asset_id: asset.id }).where("id", "=", attached.id).execute();

    const result = await sweepAbandonedUploads();
    expect(result.files).toBe(2);

    expect(await rowExists(neverSent.id)).toBe(false);
    expect(await rowExists(shortAndOld.id)).toBe(false);
    expect(existsSync(local().pathFor(shortAndOld.key))).toBe(false);

    expect(await rowExists(wholeAndOld.id)).toBe(true);
    expect((await readFile(local().pathFor(wholeAndOld.key))).length).toBe(10);
    expect(await rowExists(stillSending.id)).toBe(true);
    expect(await rowExists(shortButRecent.id)).toBe(true);
    expect(existsSync(local().pathFor(shortButRecent.key))).toBe(true);
    expect(await rowExists(attached.id)).toBe(true);
  });

  test("a file that cannot be checked (anything but missing) is left for a later round; the rest are still swept", async () => {
    const unreadable = await upload(10, 72, "none");
    const neverSent = await upload(10, 72, "none");
    // A link to itself: checking it fails with ELOOP, not "no such file". Any
    // such failure (permissions, a disk error) says nothing about whether the bytes landed.
    const target = local().pathFor(unreadable.key);
    await mkdir(path.dirname(target), { recursive: true });
    await symlink(target, target);
    try {
      const result = await sweepAbandonedUploads();
      expect(result.files).toBe(1);
      expect(await rowExists(unreadable.id)).toBe(true);
      expect(await rowExists(neverSent.id)).toBe(false);
    } finally {
      await rm(target, { force: true });
    }
  });

  test("leftover partial uploads older than a day are removed from disk; newer ones and real files stay", async () => {
    const root = config().storage.root;
    const dir = path.join(root, "ab", "cd");
    await mkdir(dir, { recursive: true });
    const stale = path.join(dir, "abcdefgh.x1y2z3.part");
    const fresh = path.join(dir, "abcdefgi.x1y2z4.part");
    const real = path.join(dir, "abcdefgj");
    for (const file of [stale, fresh, real]) await writeFile(file, "bytes");
    const old = new Date(Date.now() - 30 * HOUR);
    await utimes(stale, old, old);
    await utimes(real, old, old);

    const result = await sweepAbandonedUploads();
    expect(result.partials).toBe(1);
    expect([existsSync(stale), existsSync(fresh), existsSync(real)]).toEqual([false, true, true]);
  });

  test("runs every hour", () => {
    expect(UPLOAD_CLEANUP_CRON).toBe("23 * * * *");
  });
});
