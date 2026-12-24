// The records the API returns. One definition, used by the backend that builds
// them and by the app that reads them, so the two cannot drift apart.

export const ENTRY_KINDS = ["text", "voice", "photo", "video"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const INPUT_KINDS = ["text", "audio", "image", "video"] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

/** Which kind of entry an input of each kind starts. */
export const ENTRY_KIND_FOR_INPUT: Record<InputKind, EntryKind> = { text: "text", audio: "voice", image: "photo", video: "video" };

export const ENTRY_ORIGINS = ["live", "imported"] as const;
export type EntryOrigin = (typeof ENTRY_ORIGINS)[number];

export const ENTRY_AI_MODES = ["full", "off", "quiet"] as const;
export type EntryAiMode = (typeof ENTRY_AI_MODES)[number];

export const ENTRY_STATUSES = ["saved", "processing", "ready", "failed"] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export const INPUT_STATUSES = ["stored", "processing", "transcribed", "failed"] as const;
export type InputStatus = (typeof INPUT_STATUSES)[number];

export const INPUT_ROLES = ["original", "addition"] as const;
export type InputRole = (typeof INPUT_ROLES)[number];

export const TRANSCRIPT_SOURCES = ["typed", "machine", "user"] as const;
export type TranscriptSource = (typeof TRANSCRIPT_SOURCES)[number];

/**
 * The pipeline passes, in the order they run for an entry. Phase 1 brought
 * normalize, segment and the embedding half of connect; phase 2 adds extract,
 * resolve, the linking half of connect, and propose. Reflect arrives in phase 3.
 */
export const PASSES = ["normalize", "segment", "extract", "resolve", "connect", "propose"] as const;
export type PassName = (typeof PASSES)[number];

export const RUN_STATUSES = ["running", "succeeded", "failed", "skipped"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_TRIGGERS = ["upload", "addition", "correction", "rerun"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const AI_CAPABILITIES = ["speech_to_text", "vision", "llm", "embedding"] as const;
export type AiCapability = (typeof AI_CAPABILITIES)[number];

/**
 * The passes that ask a language model, each of which may have its own
 * (AI_LLM_SEGMENT, ...). "summary" is connect's summary sheets; "propose"
 * is propose's one model call, the evening done-match (proposing itself is rules).
 */
export const LLM_PASSES = ["segment", "extract", "resolve", "summary", "propose"] as const;
export type LlmPass = (typeof LLM_PASSES)[number];

/** A calendar day, "YYYY-MM-DD". An entry belongs to the day it is about. */
export type ISODate = string;
/** An instant, ISO 8601 with offset. */
export type ISODateTime = string;

/** A word or phrase the machine was unsure of, by position in the transcript text. */
export interface Uncertain {
  start_char: number;
  end_char: number;
  text: string;
  reason: string;
  confidence?: number;
}

export interface Transcript {
  id: number;
  version: number;
  source: TranscriptSource;
  text: string;
  /** Flags still waiting for you. Empty once corrected or confirmed. */
  uncertain: Uncertain[];
  language?: string | null;
  /** True when the transcript carries recording times. */
  timed: boolean;
  created_at: ISODateTime;
  current: boolean;
  /** How many versions this input's transcript has (on the current one only). */
  versions?: number;
}

export interface Moment {
  id: number;
  position: number;
  start_char: number;
  end_char: number;
  start_ms: number | null;
  end_ms: number | null;
  text: string;
  label: string | null;
  /** People, places, projects and interests found in this moment (single entry only). */
  mentions?: import("./phase2").Mention[];
  /** Events, accomplishments, intentions and self-descriptions found in it (single entry only). */
  items?: import("./phase2").ExtractedItem[];
  /** The core memories this moment backs (single entry only). */
  memories?: import("./memories").MemoryRef[];
}

/** One raw input of an entry: typed text, or an audio, image or video file. */
export interface EntryInput {
  id: number;
  kind: InputKind;
  role: InputRole;
  position: number;
  status: InputStatus;
  status_detail: string | null;
  duration_ms: number | null;
  captured_at: ISODateTime | null;
  added_at: ISODateTime;
  /** Redirects to a short-lived private link to the original file. Files only. */
  media_url?: string;
  /** A seekable audio copy, when one exists. Audio inputs only. */
  playback_url?: string;
  filename?: string;
  content_type?: string;
  byte_size?: number;
  /** Present on a single entry, absent in lists. */
  transcript?: Transcript | null;
  moments?: Moment[];
}

export interface Entry {
  id: number;
  kind: EntryKind;
  origin: EntryOrigin;
  /** The day the entry is about. */
  occurred_on: ISODate;
  /** When it was captured, if known. */
  occurred_at: ISODateTime | null;
  /** When it reached the journal. */
  uploaded_at: ISODateTime;
  status: EntryStatus;
  status_detail: string | null;
  preview: string | null;
  archived: boolean;
  processed_at: ISODateTime | null;
  moment_count: number;
  uncertain_count: number;
  /** Suggestions from this entry still waiting in the inbox. */
  pending_suggestions?: number;
  /**
   * How far models may read the entry. "off": imported, and no model reads what
   * came with it; "quiet": imported, then read on request, but never the source
   * of a suggestion. Optional so an older server still satisfies the type.
   */
  ai?: EntryAiMode;
  /** The export an imported entry came from (single entry only). */
  imported_from?: import("./imports").ImportedFrom | null;
  /** The first few moment labels (lists only). */
  labels?: string[];
  inputs: EntryInput[];
}

/** One pass over one entry, with exactly what the model was given and returned. */
export interface PipelineRun {
  id: number;
  asset_id: number | null;
  pass: string;
  /** For example "segment@1". */
  rule_version: string;
  trigger: RunTrigger;
  status: RunStatus;
  provider: string | null;
  model: string | null;
  input: unknown;
  output: unknown;
  usage: Record<string, number>;
  cost_usd: number | null;
  error: string | null;
  started_at: ISODateTime | null;
  finished_at: ISODateTime | null;
  duration_ms: number | null;
}

export interface SearchResult extends Moment {
  /** The matching passage in pieces, so the client never renders server HTML. */
  highlight: { text: string; hit: boolean }[];
  matched: "words" | "meaning";
  input_id: number;
  entry: Pick<Entry, "id" | "kind" | "occurred_on" | "occurred_at">;
}

export interface ModelChoice {
  provider: string;
  model: string;
}

export interface Status {
  models: Record<AiCapability, ModelChoice | null>;
  /**
   * Only the passes whose language model differs from `models.llm`: their own
   * model, or null when that pass has none. Absent when every pass uses the main one.
   */
  llm_by_pass?: Partial<Record<LlmPass, ModelChoice | null>>;
  /** "local" for the server's disk, otherwise object storage. */
  storage: string;
  rulebooks: { pass: string; version: number; notes: string | null }[];
  counts: {
    entries: number;
    archived: number;
    moments: number;
    waiting: number;
    failed: number;
    /** Phase 2. Optional so an older server still satisfies the type. */
    people?: number;
    interests?: number;
    inbox?: number;
    open_tasks?: number;
    /** Core memories that are not archived. */
    core_memories?: number;
  };
  spend_usd: number;
  /**
   * What the passes have spent since this month began in the owner's time
   * zone, where the model's price is known. Optional so an older server still
   * satisfies the type.
   */
  spend_month_usd?: number;
  /** The monthly model budget in dollars (AI_MONTHLY_LIMIT_USD), or null when there is none. */
  monthly_limit_usd?: number | null;
  /** Nightly backups. Optional so an older server still satisfies the type. */
  backup?: BackupStatus;
}

/** partial: the database dump is whole, but some files could not be backed up. */
export const BACKUP_RUN_STATUSES = ["running", "succeeded", "partial", "failed"] as const;
export type BackupRunStatus = (typeof BACKUP_RUN_STATUSES)[number];

/** How many hours without a successful backup before the status warns. */
export const BACKUP_OVERDUE_HOURS = 48;

export interface BackupStatus {
  /** False when the server has no backup settings: nothing is backed up. */
  enabled: boolean;
  /** The newest run, whatever became of it. Times are ISO 8601. */
  last_run: { status: BackupRunStatus; started_at: string; finished_at: string | null; files_failed: number } | null;
  /** When the newest fully successful run finished (a partial one does not count). */
  last_success_at: string | null;
  /** On, and no whole database dump (a succeeded or partial run) in the last BACKUP_OVERDUE_HOURS hours though there should be. */
  overdue: boolean;
}

export interface SessionState {
  state: "setup_required" | "signed_out" | "signed_in";
  setup_token_required: boolean;
  user: {
    email: string;
    recovery_codes_left: number;
    time_zone?: string;
    /**
     * How unanswered reminders nudge: the values in effect, the server's
     * defaults, and whether each is the owner's own (`_set`) rather than the
     * default, even when equal to it. `_set` is optional so an older server still satisfies the type.
     */
    reminders?: {
      nudge_minutes: number;
      max_nudges: number;
      nudge_minutes_default: number;
      max_nudges_default: number;
      nudge_minutes_set?: boolean;
      max_nudges_set?: boolean;
    };
  } | null;
  /** Required in the X-CSRF-Token header on changes made with the session cookie. */
  csrf_token: string;
  /** Only when a token session was asked for: the bearer token, shown once. */
  token?: string;
}

/** The error body of every non-2xx JSON response. */
export interface ApiErrorBody {
  /** Stable machine-readable code, e.g. "signed_out", "otp_required", "csrf", "invalid", "not_found". */
  error: string;
  /** A sentence that can be shown to the person. */
  message: string;
}
