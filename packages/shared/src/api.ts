import { z } from "zod";
import { isoDate } from "./dates";
import { ENTRY_KINDS, ENTRY_ORIGINS, INPUT_KINDS, PASSES } from "./domain";
import type { Entry, PipelineRun, SearchResult, SessionState, Status, Transcript } from "./domain";
import type { EntityRef } from "./phase2";
import { keptText } from "./text";

// The API surface: every route, what it takes and what it returns.
//
// Sessions come in two forms. The web app uses an httpOnly cookie and must send
// the CSRF token on anything that changes something. The iPhone app asks for a
// token session and sends `Authorization: Bearer <token>`; no CSRF token needed.

const isoDateTime = z.string().datetime({ offset: true });
const sessionKind = z.enum(["cookie", "token"]).default("cookie");

// --- account ---------------------------------------------------------------

/** GET /api/session -> SessionState */
/** DELETE /api/session -> SessionState */

/**
 * POST /api/session -> SessionState. 401 `otp_required` when the password is
 * right and no code was sent. 429 `slow_down` after too many attempts from one
 * address. 429 `guarded` for every failure while many have failed from
 * everywhere: send the password and the code together then.
 */
export const signInRequest = z.object({
  email: z.string(),
  password: z.string(),
  otp: z.string().optional(),
  recovery_code: z.string().optional(),
  session: sessionKind,
  /** Sign every other browser and phone out once signed in: the way back in when a device is lost or stolen. */
  end_other_sessions: z.boolean().optional(),
});
export type SignInRequest = z.input<typeof signInRequest>;

/** POST /api/setup -> SetupResponse (201). Only while the journal has no owner. */
export const setupRequest = z.object({
  email: z.string(),
  password: z.string(),
  setup_token: z.string().optional(),
  /** "token" for a client without cookies (the iPhone app): no cookies are set and no CSRF token is needed. */
  session: sessionKind,
});
export type SetupRequest = z.input<typeof setupRequest>;

export interface SetupResponse {
  /** The TOTP secret in groups of four, for typing by hand. */
  secret: string;
  otp_uri: string;
  /** A QR code of otp_uri as standalone SVG markup. */
  qr_svg: string;
  /** Identifies this setup when confirming it. Lets a client without cookies finish. */
  setup_id: string;
}

/** POST /api/setup/confirm -> SetupConfirmResponse */
export const setupConfirmRequest = z.object({
  otp: z.string(),
  setup_id: z.string().optional(),
  session: sessionKind,
});
export type SetupConfirmRequest = z.input<typeof setupConfirmRequest>;

export interface SetupConfirmResponse {
  recovery_codes: string[];
  csrf_token: string;
  token?: string;
}

/**
 * POST /api/authenticator -> NewAuthenticatorResponse. For a lost phone: the
 * password and a recovery code start setting up a new authenticator app, signed
 * in or not. Limited and refused exactly like POST /api/session (one 401
 * `invalid_credentials` whichever is wrong, 429 `slow_down`, 429 `guarded`).
 * Nothing changes and the recovery code is not spent until the confirm.
 */
export const newAuthenticatorRequest = z.object({
  email: z.string(),
  password: z.string(),
  recovery_code: z.string(),
  /** As for setup: "token" for the iPhone app, which then needs no CSRF token. */
  session: sessionKind,
});
export type NewAuthenticatorRequest = z.input<typeof newAuthenticatorRequest>;

export interface NewAuthenticatorResponse extends Omit<SetupResponse, "setup_id"> {
  /** Send it back to confirm. Works for 15 minutes, and only while the password and that recovery code stay as they were. */
  reset_id: string;
}

/**
 * POST /api/authenticator/confirm -> SetupConfirmResponse. Takes a code from
 * the new app. The old app, the old recovery codes and every session stop
 * working, and this client is signed in afresh. 422 `invalid_code` (try again)
 * or 422 `reset_expired` (start again).
 */
export const confirmNewAuthenticatorRequest = z.object({
  reset_id: z.string(),
  otp: z.string(),
  session: sessionKind,
});
export type ConfirmNewAuthenticatorRequest = z.input<typeof confirmNewAuthenticatorRequest>;

/** One signed-in browser or phone, as the owner's list of them shows it. Never carries the token or its digest. */
export interface SignedInSession {
  id: number;
  /** "cookie" for a browser, "token" for the iPhone app. */
  kind: "cookie" | "token";
  /** What the device said it was when it signed in, cut to 500 characters. */
  user_agent: string | null;
  created_at: string;
  last_seen_at: string;
  /** The session this request was made with. */
  current: boolean;
}

/**
 * GET /api/account/sessions -> SessionsResponse, newest use first.
 * DELETE /api/account/sessions/:id -> SessionsResponse. Ends that one; 404 when there is none.
 *   Ending this one signs this device out and needs nothing more; ending another needs an EndSessionsRequest body.
 * DELETE /api/account/sessions -> SessionsResponse. Ends every session but this one. Needs an EndSessionsRequest body.
 * 401 `invalid_credentials` when the code is missing or wrong.
 */
export interface SessionsResponse {
  sessions: SignedInSession[];
}

/** A current code from the authenticator app, or a recovery code (spent), to sign other devices out. */
export const endSessionsRequest = z.object({
  otp: z.string().optional(),
  recovery_code: z.string().optional(),
});
export type EndSessionsRequest = z.input<typeof endSessionsRequest>;

/**
 * POST /api/account/password -> ChangePasswordResponse. Needs the current
 * password and either a code from the authenticator app or a recovery code.
 * 401 `invalid_credentials` when any of them is wrong. Every other session ends.
 */
export const changePasswordRequest = z.object({
  current_password: z.string(),
  new_password: z.string(),
  otp: z.string().optional(),
  recovery_code: z.string().optional(),
});
export type ChangePasswordRequest = z.input<typeof changePasswordRequest>;

export interface ChangePasswordResponse {
  /** How many other sessions were ended. */
  sessions_ended: number;
}

/**
 * POST /api/account/recovery-codes -> RecoveryCodesResponse. Needs a current
 * code from the authenticator app. The old codes stop working; the new ones are
 * shown only in this reply.
 */
export const newRecoveryCodesRequest = z.object({
  otp: z.string(),
});
export type NewRecoveryCodesRequest = z.input<typeof newRecoveryCodesRequest>;

export interface RecoveryCodesResponse {
  recovery_codes: string[];
}

// --- uploads ----------------------------------------------------------------

/** POST /api/uploads -> UploadResponse (201). Then send the bytes to `direct_upload`. */
export const uploadRequest = z.object({
  blob: z.object({
    filename: z.string().min(1),
    byte_size: z.number().int().positive(),
    content_type: z.string().min(1),
    /** Base64 MD5 of the file. Optional; when sent, storage verifies it. */
    checksum: z.string().optional(),
  }),
});
export type UploadRequest = z.input<typeof uploadRequest>;

export interface UploadResponse {
  /** Hand this back when creating the entry or adding the input. */
  signed_id: string;
  /** PUT the file's bytes here with exactly these headers. */
  direct_upload: { url: string; headers: Record<string, string> };
}

// --- entries ----------------------------------------------------------------

export const inputRequest = z.object({
  kind: z.enum(INPUT_KINDS).optional(),
  /** Typed text. Exactly one of `text` and `signed_id` is given. */
  text: z.string().optional(),
  signed_id: z.string().optional(),
  /** Idempotency key from the capture outbox. */
  client_uid: keptText().optional(),
  duration_ms: z.number().int().nonnegative().optional(),
  captured_at: isoDateTime.optional(),
});
export type InputRequest = z.input<typeof inputRequest>;

/** POST /api/entries -> { entry } (201, or 200 when client_uid was already saved) */
export const createEntryRequest = z.object({
  kind: z.enum(ENTRY_KINDS).optional(),
  origin: z.enum(ENTRY_ORIGINS).optional(),
  occurred_on: isoDate.optional(),
  occurred_at: isoDateTime.optional(),
  client_uid: keptText().optional(),
  inputs: z.array(inputRequest),
});
export type CreateEntryRequest = z.input<typeof createEntryRequest>;

/** GET /api/entries?limit&cursor&archived&on -> EntryList */
export interface EntryList {
  entries: Entry[];
  next_cursor: string | null;
}

/** GET /api/entries/:id, PATCH /api/entries/:id, POST .../archive, .../unarchive -> EntryResponse */
export interface EntryResponse {
  entry: Entry;
}

export const updateEntryRequest = z.object({ occurred_on: isoDate });
export type UpdateEntryRequest = z.input<typeof updateEntryRequest>;

/** POST /api/entries/:id/reprocess -> EntryResponse (202). No passes = retry what is missing. */
export const reprocessRequest = z.object({
  passes: z.array(z.enum(PASSES)).optional(),
  versions: z.partialRecord(z.enum(PASSES), z.number().int().positive()).optional(),
});
export type ReprocessRequest = z.input<typeof reprocessRequest>;

/** GET /api/entries/:id/runs -> RunList */
export interface RunList {
  runs: PipelineRun[];
}

/** POST /api/entries/:id/inputs (body: InputRequest) -> EntryResponse (201) */

// --- inputs -----------------------------------------------------------------

/** GET /api/inputs/:id/media[?track=audio][&download=1] -> 302 to a link that expires in minutes */
/** GET /api/inputs/:id/media/link[?track=audio] -> MediaLink, for players that cannot follow an authenticated redirect */
export interface MediaLink {
  url: string;
  expires_at: string;
}

/** GET /api/inputs/:id/transcripts -> TranscriptList (every version, oldest first) */
export interface TranscriptList {
  transcripts: Transcript[];
}

/** PATCH /api/inputs/:id/transcript -> EntryResponse */
export const correctTranscriptRequest = z.object({ text: z.string() });
export type CorrectTranscriptRequest = z.input<typeof correctTranscriptRequest>;

/** POST /api/inputs/:id/transcript/confirm -> EntryResponse */

// --- search, export, status ---------------------------------------------------

/** The most moments one search gives back. */
export { SEARCH_LIMIT } from "./values";

/**
 * GET /api/search?q&from&to&kind&entity -> SearchResponse. `entity` is an id:
 * only moments that mention it (the survivor, when it was merged away). With
 * filters and no words: the newest matching moments, matched "words", no hits.
 */
export interface SearchResponse {
  query: string;
  /** Who or what the results were narrowed to, as it is called now. Only when `entity` was asked for. */
  entity?: EntityRef;
  results: SearchResult[];
}

/** GET /api/export -> a zip, streamed */
/** GET /api/status -> Status */
/** GET /up -> 200 when the server is healthy */

// --- devices (iPhone push) ----------------------------------------------------

/** POST /api/devices -> { device: { id } }. Registers this phone for native push. Nothing is sent in phase 1. */
export const registerDeviceRequest = z.object({
  platform: z.enum(["ios", "android", "web"]),
  push_token: z.string().min(1),
  name: z.string().optional(),
});
export type RegisterDeviceRequest = z.input<typeof registerDeviceRequest>;

/** DELETE /api/devices -> { removed }. Forgets this device, so the server stops sending reminders to it. */
export const unregisterDeviceRequest = z.object({ push_token: z.string().min(1) });
export type UnregisterDeviceRequest = z.input<typeof unregisterDeviceRequest>;

export type { Entry, PipelineRun, SearchResult, SessionState, Status, Transcript };
