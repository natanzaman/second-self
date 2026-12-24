import type { Readable } from "node:stream";
import { config } from "../config";
import type { FileRow } from "../db/schema";
import { LocalStorage } from "./local";
import { S3Storage } from "./s3";

// Where raw files live. Two drivers behind one interface: the server's disk for
// development and tests, and any S3-compatible bucket for production. Either
// way the bucket is private: clients only ever get short-lived signed links.

export const LINK_SECONDS = 5 * 60;

export interface UploadTarget {
  url: string;
  headers: Record<string, string>;
}

export interface LinkOptions {
  filename: string;
  contentType: string | null;
  disposition: "inline" | "attachment";
  /** Scheme and host for links that must be absolute. Empty for a link relative to this server. */
  baseUrl: string;
  expiresIn?: number;
}

export interface ByteRange {
  start: number;
  end: number;
}

export interface Storage {
  readonly name: "local" | "s3";
  /** Where the client should PUT the bytes of a new file. */
  uploadTarget(file: { key: string; content_type: string | null; byte_size: number; checksum: string | null }, baseUrl: string): Promise<UploadTarget>;
  /** The stored object's size, or null if nothing has landed under this key. */
  stat(key: string): Promise<{ size: number } | null>;
  /**
   * Like `stat`, but null only when the store says plainly that nothing is
   * there; any other failure (permissions, a disk or network error) throws.
   * For anything that would act on "not landed", such as the upload clean-up.
   */
  statStrict(key: string): Promise<{ size: number } | null>;
  read(key: string, range?: ByteRange): Promise<Readable>;
  /** Runs `work` with a path to the object on local disk. The file must only be read. */
  withLocalFile<T>(key: string, work: (path: string) => Promise<T>): Promise<T>;
  /** Stores a local file under a key. */
  put(key: string, path: string, contentType: string): Promise<void>;
  /** A private link to the object that stops working after a few minutes. */
  link(key: string, options: LinkOptions): Promise<string>;
  /**
   * Removes an object that never became whole: an upload that landed short, or
   * a copy an import made for an entry it did not get to save (no files row has it).
   * Raw files are never removed: nothing else may call this.
   */
  discardIncomplete(key: string): Promise<void>;
  /** Removes the zip of an import, once nothing more is wanted from it. Refuses any other file, whoever asks. */
  discardImportZip(file: ImportZip): Promise<void>;
  /** Bytes free where files are kept, or null when that has no limit we know of. */
  freeBytes(): Promise<number | null>;
}

export type ImportZip = Pick<FileRow, "key" | "role" | "asset_id">;

/** Every driver asks this before it removes a zip: a raw file must never go this way. */
export function assertImportZip(file: ImportZip): void {
  if (file.role !== "import_zip" || file.asset_id !== null) throw new Error("Only the zip of an import may be discarded");
}

let current: Storage | null = null;

export function storage(): Storage {
  current ??= config().storage.driver === "s3" ? new S3Storage(config().storage) : new LocalStorage(config().storage.root);
  return current;
}

export function resetStorage(): void {
  current = null;
}
