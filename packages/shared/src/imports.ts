import { z } from "zod";
import type { ISODate, ISODateTime } from "./domain";

// Bringing in an old journal: a Day One JSON export or an Apple Journal export,
// as one zip.
//
//   1. POST /api/imports            says a zip is coming; its bytes go to `direct_upload`
//   2. POST /api/imports/:id/scan   the zip has landed: read it, save nothing yet
//   3. POST /api/imports/:id/save   make the entries. Free: no model is called
//   4. POST /api/imports/:id/read   optional, paid: read them with AI, up to a
//                                   dollar limit the owner approves
//
// Steps 2, 3 and 4 run as jobs; the client polls GET /api/imports/:id.

export const IMPORT_SOURCES = ["day_one", "apple_journal"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

/**
 * uploading -> scanning -> scanned -> saving -> saved. `failed` keeps the
 * reason in status_detail. Failed with `found` set, the save stopped: save again
 * and it carries on where it stopped. Failed without it, scan again.
 */
export const IMPORT_STATUSES = ["uploading", "scanning", "scanned", "saving", "saved", "failed"] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** paused: stopped by the limit, the month's budget or the owner; it can be started again. */
export const IMPORT_READ_STATES = ["reading", "paused", "done"] as const;
export type ImportReadState = (typeof IMPORT_READ_STATES)[number];

/** Something in the export that will not come in, or came in without a part, said plainly. */
export interface ImportNote {
  /** The day it was written, when known. */
  occurred_on: ISODate | null;
  /** The entry's title or first words, at most 80 characters. */
  what: string;
  why: string;
}

/** What a scan found. Counted once per entry, whether or not it has been saved yet. */
export interface ImportFound {
  /** Entries that will be (or were) saved. */
  entries: number;
  first_on: ISODate | null;
  last_on: ISODate | null;
  photos: number;
  recordings: number;
  films: number;
  /** Bytes of the files that come with those entries. */
  file_bytes: number;
  /** Bytes they will take up: the files, and an estimate for the JPEG made beside each HEIC photo. */
  needed_bytes: number;
  /** Entries already in the journal from an earlier import. */
  already_here: number;
  /** Entries or parts of entries that cannot come in; at most 100 are listed in `notes`. */
  left_out: number;
  notes: ImportNote[];
  /** A few entries as they will read, so the owner can check them before saving. */
  samples: { occurred_on: ISODate; text: string; photos: number; recordings: number; films: number }[];
  /** Bytes free on the server's disk after keeping a reserve; null when files are kept elsewhere. Worked out afresh until they are saved. */
  room_bytes: number | null;
}

export interface JournalImport {
  id: number;
  /** Null until the scan has recognised the export. */
  source: ImportSource | null;
  filename: string;
  status: ImportStatus;
  status_detail: string | null;
  created_at: ISODateTime;
  found: ImportFound | null;
  /** How far a save has got. */
  saved: number;
  /** Entries that could not be saved. While over 0, save may be asked for again; one that fails twice becomes left out. */
  failed: number;
  /** Set while every entry of this import is archived by "Undo". */
  undone_at: ISODateTime | null;
  reading: {
    state: ImportReadState;
    /** Why it is paused, or what was left undone when it is done, in a sentence. */
    detail: string | null;
    /** Of the entries asked for in the latest POST read: how many, read so far, and not readable. */
    of: number;
    read: number;
    failed: number;
    /** The limit of the latest POST read, and what has been spent since it. */
    limit_usd: number;
    spent_usd: number;
  } | null;
}

/** GET /api/imports -> ImportList, newest first. Ones still "uploading" are left out. */
export interface ImportList {
  imports: JournalImport[];
}

/** GET /api/imports/:id, and every POST below unless it says otherwise -> ImportResponse */
export interface ImportResponse {
  import: JournalImport;
}

/** POST /api/imports -> StartImportResponse (201). The file is a zip. 422 when it does not fit on the server. */
export const startImportRequest = z.object({
  filename: z.string().min(1),
  byte_size: z.number().int().positive(),
});
export type StartImportRequest = z.input<typeof startImportRequest>;

export interface StartImportResponse extends ImportResponse {
  direct_upload: { url: string; headers: Record<string, string> };
}

/** POST /api/imports/:id/scan (202). Again after a failed scan: tries again. */
/** POST /api/imports/:id/save (202). From scanned; from failed with `found` set; from saved while `failed` > 0. */
/** POST /api/imports/:id/undo -> archives every entry it made. Nothing is deleted. */
/** POST /api/imports/:id/redo -> brings back exactly those that undo archived. */
/** DELETE /api/imports/:id -> { removed: true }. Only before anything was saved, and 409 while a job runs: forgets the zip. */

/** GET /api/imports/:id/estimate -> ImportEstimate. Calls no model and costs nothing. */
export interface ImportEstimate {
  /** Unread entries (those that failed to be read included) by the year they are about, newest year first. */
  years: { year: number; entries: number; estimate_usd: number }[];
  /** False when a model that would be used is missing or has no known price: reading cannot be offered. */
  available: boolean;
  /** Why not, in a sentence. */
  reason: string | null;
  /** What is left of this month's model budget, or null when there is none. */
  month_left_usd: number | null;
}

/**
 * POST /api/imports/:id/read (202). Reads the unread entries of those years.
 * No new entry is started once the import's spending, with what is under way,
 * would pass limit_usd. The limit is for this request alone: carrying on later takes a new one. 422 when the limit is over what is left of the month's budget.
 */
export const readImportRequest = z.object({
  years: z.array(z.number().int()).min(1),
  limit_usd: z.number().positive().max(1000),
});
export type ReadImportRequest = z.input<typeof readImportRequest>;

/** POST /api/imports/:id/read/pause -> ImportResponse. Entries already under way finish. */

/** Where an imported entry came from, on a single entry only. */
export interface ImportedFrom {
  import_id: number;
  source: ImportSource;
  place: string | null;
  tags: string[];
  starred: boolean;
  /** Files that were with it but could not come in, by name. */
  left_out: string[];
}
