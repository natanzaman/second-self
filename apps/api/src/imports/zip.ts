import { isUtf8 } from "node:buffer";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import * as yauzl from "yauzl";
import { appleEntries, applePages } from "./apple-journal";
import { dayOneEntries, dayOneJournals } from "./day-one";
import { ImportError, MAX_FILE_BYTES, type OpenExport } from "./types";

// The zip an owner uploads, which nobody here made. Its file names are only ever
// looked up, never used as paths; sizes in its headers are checked against the
// bytes that come out; and it is read in place, one file at a time.

const MAX_FILES = 200_000;
const DAMAGED = "This zip is damaged or incomplete. Export your journal again and upload the new file.";

export interface ZipFile {
  /** Its name in the zip as it stands: the key for copyOut. */
  path: string;
  /** The same below any wrapping folder. */
  name: string;
  size: number;
  entry: yauzl.Entry;
}

/** Two spellings of one name: letters of either case, accents joined or apart (Macs write them apart). */
const keyOf = (name: string) => name.normalize("NFC").toLowerCase();

export class ZipFiles {
  private readonly byPath = new Map<string, ZipFile>();
  private readonly byName = new Map<string, ZipFile>();

  private constructor(private readonly zip: yauzl.ZipFile) {}

  static async open(zipFile: string): Promise<ZipFiles> {
    let zip: yauzl.ZipFile;
    try {
      // Names and sizes are checked here instead: one odd name must not sink the rest.
      zip = await yauzl.openPromise(zipFile, { autoClose: false, decodeStrings: false, validateEntrySizes: false });
    } catch (error) {
      if (isSystemError(error)) throw error;
      throw new ImportError("This file is not a zip, or it did not arrive whole. Upload the zip exactly as the app exported it.");
    }
    try {
      const files = new ZipFiles(zip);
      await files.list();
      return files;
    } catch (error) {
      zip.close();
      if (error instanceof ImportError || isSystemError(error)) throw error;
      throw new ImportError(DAMAGED);
    }
  }

  private async list() {
    if (this.zip.entryCount > MAX_FILES) throw new ImportError("This zip holds too many files. Export a shorter range and bring it in piece by piece.");
    for await (const entry of this.zip.eachEntry()) {
      const name = nameOf(entry);
      if (name.endsWith("/") || yauzl.validateFileName(name) !== null || isClutter(name)) continue;
      if (entry.isEncrypted()) throw new ImportError("This zip is locked with a password. Export your journal again without one.");
      if (!entry.canDecodeFileData()) throw new ImportError("This zip is packed in a way that cannot be read here. Upload the zip exactly as the app exported it.");
      if (!this.byPath.has(name)) this.byPath.set(name, { path: name, name, size: entry.uncompressedSize, entry: slim(entry) });
    }

    const prefix = wrapping([...this.byPath.keys()]);
    for (const file of this.byPath.values()) {
      file.name = file.path.slice(prefix.length);
      if (!this.byName.has(keyOf(file.name))) this.byName.set(keyOf(file.name), file);
    }
  }

  all(): IterableIterator<ZipFile> {
    return this.byPath.values();
  }

  /** By its name below any wrapping folder, whatever its case. */
  find(name: string): ZipFile | undefined {
    return this.byName.get(keyOf(name));
  }

  /**
   * The bytes of one file. Fails when more than `cap` come out, or not as many as
   * the header says, whichever is noticed first.
   */
  async *read(file: ZipFile, cap: number, tooBig: string): AsyncGenerator<Buffer> {
    if (file.size > cap) throw new ImportError(tooBig);
    let stream: Readable | null = null;
    let count = 0;
    let sum = 0;
    try {
      stream = await this.zip.openReadStreamPromise(file.entry);
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        count += chunk.length;
        if (count > file.size) throw new ImportError(DAMAGED);
        sum = crc32(chunk, sum);
        yield chunk;
      }
      // The zip goes once its entries are saved, so a flipped byte has to be noticed now.
      if (count !== file.size || sum !== file.entry.crc32) throw new ImportError(DAMAGED);
    } catch (error) {
      if (error instanceof ImportError || isSystemError(error)) throw error;
      // What zlib and yauzl throw: the packed bytes make no sense.
      throw new ImportError(DAMAGED);
    } finally {
      stream?.destroy();
    }
  }

  /** A whole small file as text. */
  async text(file: ZipFile, cap: number, tooBig: string): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of this.read(file, cap, tooBig)) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8").replace(/^\ufeff/, "");
  }

  async copyOut(zipPath: string, target: string, signal?: AbortSignal): Promise<number> {
    signal?.throwIfAborted();
    const file = this.byPath.get(zipPath);
    if (!file) throw new ImportError("A file that belongs to this entry is not in the zip.");
    let count = 0;
    const bytes = this.read(file, MAX_FILE_BYTES, "A file in this zip is larger than 4 GB.");
    try {
      await pipeline(
        Readable.from(bytes),
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            count += chunk.length;
            yield chunk;
          }
        },
        createWriteStream(target),
        { signal },
      );
    } catch (error) {
      await rm(target, { force: true }).catch(() => {});
      throw error;
    }
    return count;
  }

  close() {
    this.zip.close();
  }
}

/** Opens an export and says which app it came from. `ownerTimeZone` dates what carries no zone of its own. */
export async function openExport(zipFile: string, ownerTimeZone: string): Promise<OpenExport> {
  const files = await ZipFiles.open(zipFile);
  try {
    const rest = { copyOut: files.copyOut.bind(files), close: async () => files.close() };

    const names = [...files.all()].map((file) => file.name.toLowerCase());
    if (names.includes("journal.json") && names.some((name) => /^entries\/[^/]+\/entry\.json$/.test(name))) {
      throw new ImportError("This is an export from Second Self itself. Only exports from Day One and Apple Journal can be brought in.");
    }
    const journals = await dayOneJournals(files);
    if (journals.length) return { source: "day_one", entries: () => dayOneEntries(files, journals, ownerTimeZone), ...rest };
    const pages = applePages(files);
    if (pages.length) return { source: "apple_journal", entries: () => appleEntries(files, pages, ownerTimeZone), ...rest };
    throw new ImportError(unrecognised(names));
  } catch (error) {
    files.close();
    throw error;
  }
}

function unrecognised(names: string[]): string {
  const has = (pattern: RegExp) => names.some((name) => pattern.test(name));
  if (names.length === 0) return "This zip is empty.";
  if (has(/\.zip$/)) return "This zip holds other zips. Unpack it and upload the zips inside one at a time.";
  if (has(/\.doentry$|\.dayone\//)) return "This is a Day One export in its older XML format. In Day One, export again and choose JSON.";
  if (has(/\.(md|markdown|txt|pdf|xml|csv)$/)) return "This zip holds plain text, Markdown, XML or PDF files. If it came from Day One, export again and choose JSON.";
  return "This zip is not an export from Day One or Apple Journal. Upload the zip exactly as the app exported it.";
}

function nameOf(entry: yauzl.Entry): string {
  // Macs write names in UTF-8 without setting the flag that says so.
  if (isUtf8(entry.fileNameRaw)) return entry.fileNameRaw.toString("utf8").replaceAll("\\", "/");
  return yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, false);
}

/** What macOS and Windows add on their own. */
function isClutter(name: string): boolean {
  const base = path.posix.basename(name);
  return /(^|\/)__MACOSX\//.test(name) || base.startsWith("._") || base === ".DS_Store" || /^(thumbs\.db|desktop\.ini)$/i.test(base);
}

/** The folder, or folders in one another, that everything sits in; "" when there is none. */
function wrapping(names: string[]): string {
  let prefix = "";
  while (names.length) {
    const first = names[0]!.slice(prefix.length);
    const slash = first.indexOf("/");
    if (slash < 0) break;
    const folder = first.slice(0, slash + 1);
    // A folder that is part of an export is not a wrapping, even alone.
    if (/^(entries|resources|photos|videos|audios|pdfs)\/$/i.test(folder)) break;
    if (!names.every((name) => name.startsWith(prefix + folder))) break;
    prefix += folder;
  }
  return prefix;
}

/** Only what opening the file later needs; the rest of an entry is several times its size. */
function slim(entry: yauzl.Entry): yauzl.Entry {
  const { crc32: checksum, compressedSize, uncompressedSize, compressionMethod, generalPurposeBitFlag, relativeOffsetOfLocalHeader } = entry;
  return Object.assign(new yauzl.Entry(), { crc32: checksum, compressedSize, uncompressedSize, compressionMethod, generalPurposeBitFlag, relativeOffsetOfLocalHeader, extraFields: [] });
}

/** The disk's trouble, not the zip's. */
function isSystemError(error: unknown): boolean {
  return error instanceof Error && "syscall" in error;
}
