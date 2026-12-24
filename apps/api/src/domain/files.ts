import { randomKey, signToken, verifyToken } from "../crypto";
import { db, type Db } from "../db";
import type { FileRow } from "../db/schema";
import { invalid } from "../errors";
import { storage } from "../storage";

// The stored objects behind inputs. An upload begins as a file row with no
// input; creating the entry (or adding to a session) attaches it, after
// confirming the bytes really landed.

export const MAX_BYTES = 4 * 1024 * 1024 * 1024;
const UPLOADABLE = /^(audio|video|image)\//;

export interface UploadRequestBlob {
  filename: string;
  byte_size: number;
  content_type: string;
  checksum?: string;
}

/** Registers a file that is about to be uploaded. */
export async function createUpload(blob: UploadRequestBlob, conn: Db = db()): Promise<FileRow> {
  const contentType = blob.content_type.split(";")[0]!.trim().toLowerCase();
  if (!UPLOADABLE.test(contentType)) throw new UnsupportedUpload();
  if (!(blob.byte_size > 0) || blob.byte_size > MAX_BYTES) throw new UploadTooLarge();

  return conn
    .insertInto("files")
    .values({ key: randomKey(), filename: blob.filename.slice(0, 255), content_type: contentType, byte_size: blob.byte_size, checksum: blob.checksum ?? null })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Registers the zip of an import. Only the import module calls this: the zip is
 * a container, never an input, and its signed id is never given out.
 */
export async function createImportZip(filename: string, byteSize: number, conn: Db = db()): Promise<FileRow> {
  if (!(byteSize > 0) || byteSize > MAX_BYTES) throw new UploadTooLarge();
  return conn
    .insertInto("files")
    .values({ role: "import_zip", key: randomKey(), filename, content_type: "application/zip", byte_size: byteSize })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export class UnsupportedUpload extends Error {}
export class UploadTooLarge extends Error {}

/** The opaque id a client hands back to attach its upload. */
export function signedId(file: Pick<FileRow, "id">): string {
  return signToken("upload-id", { id: file.id });
}

export const unrecognisedUpload = () => invalid("That upload is not recognised.");

/**
 * Resolves a signed id to its file, confirming the upload is whole: the object
 * exists in storage and is exactly the size that was announced.
 */
export async function confirmUpload(signed: string, conn: Db = db()): Promise<FileRow> {
  const payload = verifyToken<{ id: number }>("upload-id", signed);
  if (!payload) throw unrecognisedUpload();

  const file = await conn.selectFrom("files").selectAll().where("id", "=", payload.id).executeTakeFirst();
  // An import's zip is no input, whoever holds an id for it.
  if (!file || file.asset_id !== null || file.role !== "original") throw unrecognisedUpload();

  const stored = await storage().stat(file.key);
  if (!stored) throw invalid("That upload did not arrive. Send the file again.");
  if (stored.size !== file.byte_size) throw invalid("That upload is incomplete. Send the file again.");
  return file;
}

export async function findFile(assetId: number, role: "original" | "audio_track", conn: Db = db()): Promise<FileRow | null> {
  return (await conn.selectFrom("files").selectAll().where("asset_id", "=", assetId).where("role", "=", role).executeTakeFirst()) ?? null;
}

/** Stores a derived file (the seekable audio copy) beside an input's original. */
export async function attachDerivedFile(assetId: number, role: "audio_track", source: string, filename: string, contentType: string, byteSize: number, conn: Db = db()): Promise<FileRow> {
  const key = randomKey();
  await storage().put(key, source, contentType);
  return conn
    .insertInto("files")
    .values({ asset_id: assetId, role, key, filename, content_type: contentType, byte_size: byteSize })
    .returningAll()
    .executeTakeFirstOrThrow();
}
