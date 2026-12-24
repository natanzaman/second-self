import { createHash } from "node:crypto";
import path from "node:path";
import { dayOfInstant } from "./dates";
import { JsonEntries } from "./json-entries";
import { cleanJson, extensionOf, firstWords, mediaType, type Parsed, type ParsedEntry, type ParsedMedia, plainName, unusable } from "./types";
import type { ZipFile, ZipFiles } from "./zip";

// A Day One JSON export: one JSON file per journal at the root, and the media of
// all of them in photos/, videos/, audios/ and pdfs/, each named by its MD5.
// Written from public descriptions, not a real export: whatever is not as
// described is left out with a note, never guessed at.

const MAX_JOURNAL = 1024 ** 3;
const MAX_ENTRY = 5 * 1024 * 1024;
/** How far into a JSON file the list of entries may start. */
const LOOK_AHEAD = 5 * 1024 * 1024;
const TOO_BIG = "One journal in this zip is larger than 1 GB. Export a shorter range and bring it in piece by piece.";

export async function dayOneJournals(files: ZipFiles): Promise<ZipFile[]> {
  const journals: ZipFile[] = [];
  for (const file of files.all()) {
    if (/^[^/]+\.json$/i.test(file.name) && (await hasEntries(files, file))) journals.push(file);
  }
  return journals;
}

async function hasEntries(files: ZipFiles, file: ZipFile): Promise<boolean> {
  const json = new JsonEntries(MAX_ENTRY);
  let looked = 0;
  for await (const chunk of files.read(file, MAX_JOURNAL, TOO_BIG)) {
    json.push(chunk);
    looked += chunk.length;
    if (json.found || looked > LOOK_AHEAD) break;
  }
  return json.found;
}

export async function* dayOneEntries(files: ZipFiles, journals: ZipFile[], ownerZone: string): AsyncGenerator<Parsed> {
  const media = mediaByStem(files);
  for (const journal of journals) {
    const name = path.posix.basename(journal.name, path.posix.extname(journal.name));
    const json = new JsonEntries(MAX_ENTRY);
    let position = 0;
    for await (const chunk of files.read(journal, MAX_JOURNAL, TOO_BIG)) {
      for (const item of json.push(chunk)) {
        position += 1;
        const what = firstWords(`Entry ${position} of ${plainName(name)}`);
        yield item ? readEntry(item, what, name, media, ownerZone) : { skipped: { occurred_on: null, what, why: "It is larger than 5 MB of text" } };
      }
    }
    if (!json.complete) {
      yield { skipped: { occurred_on: null, what: firstWords(`The end of ${plainName(name)}`), why: "The journal file stops in the middle, so anything after that is missing" } };
    }
  }
}

function readEntry(bytes: Buffer, what: string, journal: string, media: Map<string, ZipFile>, ownerZone: string): Parsed {
  try {
    const record = cleanJson(JSON.parse(bytes.toString("utf8")));
    if (isRecord(record)) return entryFrom(record, what, journal, media, ownerZone);
  } catch {
    // Not JSON, or nested past any sense. What the parser says quotes the text, so it goes no further.
  }
  return { skipped: { occurred_on: null, what, why: "It could not be read" } };
}

function entryFrom(record: Record<string, unknown>, what: string, journal: string, media: Map<string, ZipFile>, ownerZone: string): Parsed {
  const body = bodyOf(record);
  const label = firstWords(body) || what;
  const when = dayOfInstant(record.creationDate, record.timeZone, ownerZone);
  if (!when) return { skipped: { occurred_on: null, what: label, why: "Its date could not be read" } };

  const { found, leftOut } = mediaOf(record, media);
  if (!body && found.length === 0) {
    const why = leftOut.length ? "It has no text, and the files with it could not come in" : "It is empty";
    return { skipped: { occurred_on: when.on, what: label, why } };
  }
  return {
    entry: {
      uid: `dayone:${uuidOf(record)}`,
      occurredOn: when.on,
      occurredAt: when.at,
      body,
      title: null,
      media: found,
      source: { ...record, journal_name: journal },
      place: placeOf(record.location),
      tags: list(record.tags).filter((tag): tag is string => typeof tag === "string" && tag.trim() !== ""),
      starred: record.starred === true,
      leftOut,
    },
  };
}

/** Day One's own id, or for a record without one, the record's own digest, so that it is still known the next time. */
function uuidOf(record: Record<string, unknown>): string {
  if (typeof record.uuid === "string" && /^[\w-]{8,100}$/.test(record.uuid)) return record.uuid;
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}

// --- text -------------------------------------------------------------------------------

function bodyOf(record: Record<string, unknown>): string {
  const text = typeof record.text === "string" ? markdownToText(record.text) : "";
  return text || richText(record.richText);
}

/** Drops the marks that place media in the text, and the backslashes Day One puts before punctuation. */
function markdownToText(markdown: string): string {
  return (
    markdown
      .replaceAll("\r\n", "\n")
      // A line with nothing but media goes with its line end. (No bracket inside a
      // bracket, so that a page of "[[[[" is not searched again from each one.)
      .replace(/^[ \t]*(?:!?\[[^[\]\n]*\]\(dayone-moment:[^()\n]*\)[ \t]*)+(?:\n|$)/gm, "")
      .replace(/!?\[[^[\]\n]*\]\(dayone-moment:[^()\n]*\)/g, "")
      // In code a backslash is a backslash.
      .replace(/```[\s\S]*?```|`[^`\n]+`|\\([!-/:-@[-`{-~])/g, (whole, mark: string | undefined) => mark ?? whole)
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

function richText(value: unknown): string {
  let rich = value;
  if (typeof value === "string") {
    try {
      rich = cleanJson(JSON.parse(value));
    } catch {
      return "";
    }
  }
  if (!isRecord(rich)) return "";
  return list(rich.contents)
    .map((piece) => (isRecord(piece) && typeof piece.text === "string" ? piece.text : ""))
    .join("")
    .trim();
}

function placeOf(location: unknown): string | null {
  if (!isRecord(location)) return null;
  const parts = [location.placeName, location.localityName, location.country].filter((part): part is string => typeof part === "string" && part.trim() !== "");
  return [...new Set(parts.map((part) => part.trim()))].join(", ") || null;
}

// --- media ------------------------------------------------------------------------------

const SECTIONS = [
  { list: "photos", folder: "photos", label: "Photo" },
  { list: "videos", folder: "videos", label: "Video" },
  { list: "audios", folder: "audios", label: "Recording" },
  { list: "pdfAttachments", folder: "pdfs", label: "PDF" },
] as const;

/** "photos/<md5>" for each file: what the JSON calls the format is not always the file's extension. */
function mediaByStem(files: ZipFiles): Map<string, ZipFile> {
  const found = new Map<string, ZipFile>();
  for (const file of files.all()) {
    const parts = /^(photos|videos|audios|pdfs)\/([^/]+?)(?:\.[^./]*)?$/i.exec(file.name);
    if (parts) found.set(`${parts[1]}/${parts[2]}`.toLowerCase(), file);
  }
  return found;
}

function mediaOf(record: Record<string, unknown>, files: Map<string, ZipFile>): { found: ParsedMedia[]; leftOut: ParsedEntry["leftOut"] } {
  const items = SECTIONS.flatMap((section) =>
    list(record[section.list])
      .filter(isRecord)
      .map((item, index) => ({ section, item, number: index + 1, order: typeof item.orderInEntry === "number" ? item.orderInEntry : Number.POSITIVE_INFINITY })),
  );
  // A stable sort: those without an order stay last, as listed. (Infinity less itself is no number.)
  items.sort((a, b) => (a.order === b.order ? 0 : a.order - b.order));

  const found: ParsedMedia[] = [];
  const leftOut: ParsedEntry["leftOut"] = [];
  const seen = new Set<string>();
  for (const { section, item, number } of items) {
    const given = typeof item.filename === "string" ? plainName(item.filename) : "";
    const name = given || `${section.label} ${number}`;
    const file = [item.md5, item.identifier]
      .filter((id): id is string => typeof id === "string" && id !== "")
      .map((id) => files.get(`${section.folder}/${id}`.toLowerCase()))
      .find((one) => one !== undefined);
    const why = section.list === "pdfAttachments" ? "PDFs cannot come in" : file ? unusable(file) : "The file is not in the export";
    if (why || !file) {
      leftOut.push({ name, why: why ?? "The file is not in the export" });
      continue;
    }
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    const type = mediaType(file.name)!;
    // A recording may be kept in a file made for film.
    const media = section.list === "audios" && type.kind === "video" ? { kind: "audio" as const, contentType: "audio/mp4" } : type;
    const stem = given.replace(/\.[^.]*$/, "");
    found.push({
      ...media,
      zipPath: file.path,
      // Its own name, with the extension of the file that is really there.
      filename: stem ? `${stem}.${extensionOf(file.name)}` : plainName(file.name),
      byteSize: file.size,
      durationMs: typeof item.duration === "number" && item.duration > 0 && item.duration < 1e6 ? Math.round(item.duration * 1000) : null,
    });
  }
  return { found, leftOut };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
