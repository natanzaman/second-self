import { createReadStream } from "node:fs";
import { copyFile, link, mkdir, open, rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { randomToken, signToken, verifyToken } from "../crypto";
import { LINK_SECONDS, assertImportZip, type ByteRange, type ImportZip, type LinkOptions, type Storage, type UploadTarget } from "./index";

// Files on the server's own disk, laid out the way Active Storage's disk
// service laid them out (<key[0,2]>/<key[2,2]>/<key>), so media stored by the
// Rails app is found where it already is.
//
// The disk has no notion of a signed link, so the API serves two routes that
// accept only tokens signed here: one to receive an upload, one to read a file.

export interface UploadToken {
  key: string;
  type: string | null;
  size: number;
  md5: string | null;
}

export interface FileToken {
  key: string;
  filename: string;
  type: string | null;
  disposition: "inline" | "attachment";
}

/** How long a local upload link stays valid. A bucket's presigned link lasts an hour (src/storage/s3.ts). */
export const UPLOAD_SECONDS = 24 * 60 * 60;

export class LocalStorage implements Storage {
  readonly name = "local" as const;

  constructor(readonly root: string) {}

  pathFor(key: string): string {
    if (!/^[A-Za-z0-9_-]{6,}$/.test(key)) throw new Error("Not a storage key");
    return path.join(this.root, key.slice(0, 2), key.slice(2, 4), key);
  }

  async uploadTarget(file: { key: string; content_type: string | null; byte_size: number; checksum: string | null }, baseUrl: string): Promise<UploadTarget> {
    const token = signToken("upload", { key: file.key, type: file.content_type, size: file.byte_size, md5: file.checksum } satisfies UploadToken, UPLOAD_SECONDS);
    return {
      url: `${baseUrl}/api/uploads/${token}`,
      headers: { "Content-Type": file.content_type ?? "application/octet-stream" },
    };
  }

  static readUploadToken(token: string): UploadToken | null {
    return verifyToken<UploadToken>("upload", token);
  }

  static readFileToken(token: string): FileToken | null {
    return verifyToken<FileToken>("file", token);
  }

  async stat(key: string): Promise<{ size: number } | null> {
    try {
      return { size: (await stat(this.pathFor(key))).size };
    } catch {
      return null;
    }
  }

  async statStrict(key: string): Promise<{ size: number } | null> {
    try {
      return { size: (await stat(this.pathFor(key))).size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async read(key: string, range?: ByteRange): Promise<Readable> {
    return createReadStream(this.pathFor(key), range);
  }

  async withLocalFile<T>(key: string, work: (path: string) => Promise<T>): Promise<T> {
    const file = this.pathFor(key);
    await stat(file).catch(() => {
      throw new MissingFile(key);
    });
    return work(file);
  }

  /** Whole and safe on the disk before it has its name: an import drops the zip it copied from once this has returned. */
  async put(key: string, source: string, _contentType: string): Promise<void> {
    const target = this.pathFor(key);
    const partial = `${target}.${randomToken(6)}.part`;
    await mkdir(path.dirname(target), { recursive: true });
    try {
      await copyFile(source, partial);
      const handle = await open(partial, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(partial, target);
      await this.syncFolders(key);
    } finally {
      await rm(partial, { force: true });
    }
  }

  /** Gives a finished partial file its real name, unless something already has it: then false, and nothing changes. */
  async publish(partial: string, key: string): Promise<boolean> {
    try {
      await link(partial, this.pathFor(key));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  /** Makes a new name survive a power cut: syncs the key's folder and the two above it, which may be new as well. */
  async syncFolders(key: string): Promise<void> {
    const folder = path.dirname(this.pathFor(key));
    for (const dir of [folder, path.dirname(folder), this.root]) {
      const handle = await open(dir, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
  }

  async discardIncomplete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  async discardImportZip(file: ImportZip): Promise<void> {
    assertImportZip(file);
    await rm(this.pathFor(file.key), { force: true });
  }

  async freeBytes(): Promise<number> {
    await mkdir(this.root, { recursive: true });
    const disk = await statfs(this.root);
    return disk.bavail * disk.bsize;
  }

  async link(key: string, options: LinkOptions): Promise<string> {
    // Half of a surrogate pair cannot go in a URL.
    const filename = options.filename.toWellFormed();
    const token = signToken(
      "file",
      { key, filename, type: options.contentType, disposition: options.disposition } satisfies FileToken,
      options.expiresIn ?? LINK_SECONDS,
    );
    // The filename rides along so players that go by extension know what they are getting.
    return `${options.baseUrl}/api/files/${token}/${encodeURIComponent(filename)}`;
  }
}

/** The database knows of a file that storage does not have. */
export class MissingFile extends Error {
  constructor(key: string) {
    super(`The stored file ${key.slice(0, 6)}… is missing`);
  }
}
