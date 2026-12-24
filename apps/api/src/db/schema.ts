import type { EntryAiMode, ImportFound, ImportReadState, ImportSource, ImportStatus } from "@second-self/shared";
import type { ColumnType, Generated, Insertable, Selectable } from "kysely";

// The tables, as Kysely sees them. Names and columns match the database the
// Rails app created; see migrations/ for the SQL.

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
/** jsonb: read as a value, written as a JSON string (node-pg would turn an array into a Postgres array). */
type Json<T> = ColumnType<T, string | undefined, string>;
/** "YYYY-MM-DD" */
type DateString = ColumnType<string, string, string>;

export interface UsersTable {
  id: Generated<number>;
  email: string;
  password_digest: string;
  otp_secret: string | null;
  otp_confirmed_at: NullableTimestamp;
  otp_last_used_step: number | null;
  recovery_code_digests: Json<string[]>;
  /** IANA time zone name, set by the client. */
  time_zone: Generated<string>;
  /** The owner's own reminder settings; null means the server's defaults (`config().reminders`). */
  reminder_nudge_minutes: number | null;
  reminder_max_nudges: number | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SessionsTable {
  id: Generated<number>;
  user_id: number;
  kind: "cookie" | "token";
  token_digest: string;
  csrf_secret: string;
  user_agent: string | null;
  created_at: Timestamp;
  last_seen_at: Timestamp;
  expires_at: ColumnType<Date, Date | string, Date | string>;
}

export interface DevicesTable {
  id: Generated<number>;
  user_id: number;
  platform: string;
  push_token: string;
  name: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface RulebooksTable {
  id: Generated<number>;
  pass: string;
  version: number;
  instructions: string;
  params: Json<Record<string, unknown>>;
  notes: string | null;
  checksum: string;
  active: Generated<boolean>;
  created_at: Timestamp;
}

export interface EntriesTable {
  id: Generated<number>;
  kind: string;
  origin: Generated<string>;
  occurred_on: DateString;
  occurred_at: NullableTimestamp;
  status: Generated<string>;
  status_detail: string | null;
  preview: string | null;
  client_uid: string | null;
  processed_at: NullableTimestamp;
  archived_at: NullableTimestamp;
  /** The chain of pipeline jobs that may work on this entry; null once it finished. */
  pipeline_chain: string | null;
  /** What that chain was asked to redo, carried into a newer chain that replaces it unfinished. */
  pipeline_owed: ColumnType<PipelineOwed | null, string | null | undefined, string | null>;
  /** How many of the current chain's steps are done (see migrations/008). */
  pipeline_step: Generated<number>;
  /** How far models may read it (see migrations/016 and src/pipeline/index.ts). */
  ai_mode: Generated<EntryAiMode>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface PipelineOwed {
  force: string[];
  versions: Record<string, number>;
  /** What the chain has gathered so far, for its next job (see ChainJob in src/pipeline/index.ts). */
  carried?: { failures: string[]; paused?: string; unfinished?: string[] };
}

export interface AssetsTable {
  id: Generated<number>;
  entry_id: number;
  kind: string;
  role: Generated<string>;
  position: Generated<number>;
  body: string | null;
  duration_ms: number | null;
  captured_at: NullableTimestamp;
  status: Generated<string>;
  status_detail: string | null;
  client_uid: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface FilesTable {
  id: Generated<number>;
  asset_id: number | null;
  /** display: a JPEG of a picture browsers cannot show. import_zip: an export being brought in; it has no asset. */
  role: Generated<"original" | "audio_track" | "display" | "import_zip">;
  key: string;
  filename: string;
  content_type: string | null;
  byte_size: number;
  checksum: string | null;
  created_at: Timestamp;
}

/** Where a stretch of transcript text sits in the recording. */
export interface TimingSpan {
  start_char: number;
  end_char: number;
  start_ms?: number;
  end_ms?: number;
  confidence?: number;
}

export interface UncertainSpan {
  start_char: number;
  end_char: number;
  text: string;
  reason: string;
  confidence?: number;
}

export interface TranscriptsTable {
  id: Generated<number>;
  entry_id: number;
  asset_id: number;
  version: number;
  source: string;
  text: string;
  segments: Json<TimingSpan[]>;
  uncertain: Json<UncertainSpan[]>;
  uncertain_reviewed_at: NullableTimestamp;
  language: string | null;
  pipeline_run_id: number | null;
  current: Generated<boolean>;
  created_at: Timestamp;
}

export interface PipelineRunsTable {
  id: Generated<number>;
  entry_id: number;
  asset_id: number | null;
  rulebook_id: number | null;
  pass: string;
  rule_version: string;
  trigger: Generated<string>;
  status: Generated<string>;
  provider: string | null;
  model: string | null;
  input: Json<unknown>;
  output: Json<unknown>;
  usage: Json<Record<string, number>>;
  /** numeric(12,6): read as a string. */
  cost_usd: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  error: string | null;
  started_at: NullableTimestamp;
  finished_at: NullableTimestamp;
  duration_ms: number | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface MomentsTable {
  id: Generated<number>;
  entry_id: number;
  asset_id: number;
  transcript_id: number;
  pipeline_run_id: number | null;
  position: number;
  start_char: number;
  end_char: number;
  start_ms: number | null;
  end_ms: number | null;
  text: string;
  label: string | null;
  /** pgvector: written as "[1,2,3]", read back the same way. */
  embedding: ColumnType<string | null, string | null | undefined, string | null>;
  embedding_model: string | null;
  active: Generated<boolean>;
  superseded_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface CoreMemoriesTable {
  id: Generated<number>;
  statement: string;
  kind: string;
  level: Generated<number>;
  level_reason: string | null;
  rule_version: string | null;
  life_cycle: Generated<string>;
  verdict: string | null;
  first_seen_on: string | null;
  last_seen_on: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface EvidenceTable {
  id: Generated<number>;
  core_memory_id: number;
  moment_id: number;
  stance: Generated<string>;
  quote: string;
  note: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

// --- phase 2: extraction and actions (migrations/003_phase_two.sql) -----------

export interface EntitiesTable {
  id: Generated<number>;
  kind: string;
  name: string;
  aliases: Json<string[]>;
  relation: string | null;
  summary: string | null;
  summary_rule_version: string | null;
  first_seen_on: ColumnType<string | null, string | null | undefined, string | null>;
  last_seen_on: ColumnType<string | null, string | null | undefined, string | null>;
  mention_count: Generated<number>;
  entry_count: Generated<number>;
  merged_into_id: number | null;
  archived_at: NullableTimestamp;
  user_edited_at: NullableTimestamp;
  /** pgvector, written as "[1,2,3]". */
  embedding: string | null;
  embedding_model: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface MentionsTable {
  id: Generated<number>;
  entity_id: number;
  moment_id: number;
  entry_id: number;
  pipeline_run_id: number | null;
  surface: string;
  quote: string;
  start_char: number | null;
  end_char: number | null;
  active: Generated<boolean>;
  superseded_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface ExtractedItemsTable {
  id: Generated<number>;
  moment_id: number;
  entry_id: number;
  pipeline_run_id: number | null;
  kind: string;
  text: string;
  quote: string;
  details: Json<Record<string, unknown>>;
  active: Generated<boolean>;
  superseded_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface LinksTable {
  id: Generated<number>;
  a_type: string;
  a_id: number;
  b_type: string;
  b_id: number;
  strength: Generated<number>;
  together_count: Generated<number>;
  last_seen_on: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface LevelChangesTable {
  id: Generated<number>;
  core_memory_id: number;
  old_level: number | null;
  new_level: number;
  reason: string;
  rule_version: string;
  created_at: Timestamp;
}

export interface SuggestionsTable {
  id: Generated<number>;
  kind: string;
  status: Generated<string>;
  title: string;
  quote: string | null;
  moment_id: number | null;
  entry_id: number | null;
  extracted_item_id: number | null;
  entity_id: number | null;
  reminder_id: number | null;
  core_memory_id: number | null;
  proposal: Json<Record<string, unknown>>;
  decision: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  edited: Generated<boolean>;
  pipeline_run_id: number | null;
  rule_version: string;
  decided_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TasksTable {
  id: Generated<number>;
  title: string;
  notes: string | null;
  due_on: ColumnType<string | null, string | null | undefined, string | null>;
  status: Generated<string>;
  done_at: NullableTimestamp;
  done_source: string | null;
  done_moment_id: number | null;
  suggestion_id: number | null;
  core_memory_id: number | null;
  track_id: Generated<number | null>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface EventsTable {
  id: Generated<number>;
  title: string;
  date: DateString;
  start_time: string | null;
  end_time: string | null;
  part_of_day: string | null;
  status: Generated<string>;
  done_source: string | null;
  done_moment_id: number | null;
  suggestion_id: number | null;
  core_memory_id: number | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface RemindersTable {
  id: Generated<number>;
  title: string;
  remind_at: ColumnType<Date, Date | string, Date | string>;
  status: Generated<string>;
  sent_count: Generated<number>;
  last_sent_at: NullableTimestamp;
  next_nudge_at: NullableTimestamp;
  acknowledged_at: NullableTimestamp;
  task_id: number | null;
  event_id: number | null;
  suggestion_id: number | null;
  core_memory_id: number | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/** One nightly backup (src/backup). bigint columns come back from pg as strings. */
export interface BackupRunsTable {
  id: Generated<number>;
  status: Generated<"running" | "succeeded" | "partial" | "failed">;
  started_at: Timestamp;
  finished_at: NullableTimestamp;
  dump_key: string | null;
  bytes: ColumnType<string, number | undefined, number>;
  files_added: Generated<number>;
  files_failed: Generated<number>;
  files_skipped: Generated<number>;
  dumps_pruned: Generated<number>;
  error: string | null;
}

/** A stored file already whole in a backup bucket. */
export interface BackupFilesTable {
  endpoint: string;
  bucket: string;
  file_key: string;
  object_key: string;
  /** The file's own size. */
  plain_size: ColumnType<string, number, number>;
  /** The encrypted object's size in the bucket. */
  encrypted_size: ColumnType<string, number, number>;
  run_id: number | null;
  created_at: Generated<Timestamp>;
}

export interface VendorTranscriptsTable {
  id: Generated<number>;
  provider: string;
  external_id: string;
  asset_id: number | null;
  part: Generated<number>;
  state: Generated<"pending" | "delete">;
  attempts: Generated<number>;
  last_status: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** numeric: read as a string by node-pg, written as a number. */
type Numeric = ColumnType<string | null, number | null | undefined, number | null>;

export interface TrackGroupsTable {
  id: Generated<number>;
  name: string;
  position: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TracksTable {
  id: Generated<number>;
  kind: string;
  title: string;
  group_id: number | null;
  notes: string | null;
  started_on: DateString;
  status: Generated<string>;
  nudge_time: string | null;
  /** The owner's words for when they will do it, or (avoid) what they do instead. */
  cue: Generated<string | null>;
  target_per_day: Numeric;
  unit: string | null;
  days_of_week: ColumnType<number[] | null, number[] | null | undefined, number[] | null>;
  times_per_week: number | null;
  target_date: ColumnType<string | null, string | null | undefined, string | null>;
  target_value: Numeric;
  suggestion_id: number | null;
  core_memory_id: number | null;
  /** The status a goal track had when undoing its goal archived it; accepting again restores it. */
  status_before_undo: Generated<string | null>;
  /** The last of the owner's days a nudge went out for this track. */
  nudged_on: Generated<string | null>;
  /** When the nudge time was set: a day's nudge due before this is not sent. */
  nudge_set_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TrackDaysTable {
  id: Generated<number>;
  track_id: number;
  day: DateString;
  state: string | null;
  amount: Numeric;
  note: string | null;
  source: Generated<string>;
  moment_id: number | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/** One export being brought in, or brought in already. */
interface ImportsTable {
  id: Generated<number>;
  source: ImportSource | null;
  filename: string;
  /** The zip, while it is kept. */
  file_id: number | null;
  status: Generated<ImportStatus>;
  status_detail: string | null;
  found: ColumnType<ImportFound | null, string | null | undefined, string | null>;
  undone_at: NullableTimestamp;
  read_state: ImportReadState | null;
  read_detail: string | null;
  read_years: ColumnType<number[] | null, string | null | undefined, string | null>;
  read_limit_usd: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  read_started_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/** One entry of an export. `media` and `source` are typed by the import module. */
interface ImportItemsTable {
  id: Generated<number>;
  import_id: number;
  position: number;
  uid: string;
  occurred_on: ColumnType<string | null, string | null | undefined, string | null>;
  occurred_at: NullableTimestamp;
  body: string | null;
  media: Json<unknown[]>;
  source: ColumnType<unknown, string | null | undefined, string | null>;
  status: Generated<"pending" | "saved" | "skipped" | "failed">;
  reason: string | null;
  attempts: Generated<number>;
  entry_id: number | null;
  read_status: "waiting" | "reading" | "read" | "failed" | null;
  read_estimate_usd: ColumnType<string | null, number | string | null | undefined, number | string | null>;
}

interface LettersTable {
  id: Generated<number>;
  body: string;
  client_uid: string | null;
  sealed_on: DateString;
  open_on: DateString;
  opened_at: NullableTimestamp;
  created_at: Timestamp;
}

interface ChaptersTable {
  id: Generated<number>;
  title: string;
  note: string | null;
  client_uid: ColumnType<string | null, string | null | undefined, string | null>;
  starts_on: DateString;
  ends_on: ColumnType<string | null, string | null | undefined, string | null>;
  archived_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

interface DecisionsTable {
  id: Generated<number>;
  title: string;
  client_uid: ColumnType<string | null, string | null | undefined, string | null>;
  why: string | null;
  expected: string | null;
  confidence: number | null;
  decided_on: DateString;
  review_on: ColumnType<string | null, string | null | undefined, string | null>;
  outcome: string | null;
  verdict: string | null;
  reviewed_on: ColumnType<string | null, string | null | undefined, string | null>;
  archived_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}


/** What the owner undid of what an entry ticked or closed by itself (migrations/012). */
export interface UndoneMatchesTable {
  id: Generated<number>;
  entry_id: number;
  target: string;
  target_id: number;
  day: DateString | null;
  created_at: Timestamp;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  devices: DevicesTable;
  rulebooks: RulebooksTable;
  entries: EntriesTable;
  assets: AssetsTable;
  files: FilesTable;
  transcripts: TranscriptsTable;
  pipeline_runs: PipelineRunsTable;
  moments: MomentsTable;
  core_memories: CoreMemoriesTable;
  evidence: EvidenceTable;
  entities: EntitiesTable;
  mentions: MentionsTable;
  extracted_items: ExtractedItemsTable;
  links: LinksTable;
  level_changes: LevelChangesTable;
  suggestions: SuggestionsTable;
  tasks: TasksTable;
  events: EventsTable;
  reminders: RemindersTable;
  vendor_transcripts: VendorTranscriptsTable;
  backup_runs: BackupRunsTable;
  backup_files: BackupFilesTable;
  track_groups: TrackGroupsTable;
  tracks: TracksTable;
  track_days: TrackDaysTable;
  letters: LettersTable;
  chapters: ChaptersTable;
  decisions: DecisionsTable;
  undone_matches: UndoneMatchesTable;
  imports: ImportsTable;
  import_items: ImportItemsTable;
}

export type User = Selectable<UsersTable>;
export type Session = Selectable<SessionsTable>;
export type Rulebook = Selectable<RulebooksTable>;
export type EntryRow = Selectable<EntriesTable>;
export type AssetRow = Selectable<AssetsTable>;
export type FileRow = Selectable<FilesTable>;
export type TranscriptRow = Selectable<TranscriptsTable>;
export type PipelineRunRow = Selectable<PipelineRunsTable>;
export type MomentRow = Selectable<MomentsTable>;
export type NewMoment = Insertable<MomentsTable>;
export type EntityRow = Selectable<EntitiesTable>;
/** An entity without its embedding, which is several kilobytes a row and which only a similarity search, inside Postgres, needs. */
export type EntityFields = Omit<EntityRow, "embedding" | "embedding_model">;
/** The columns of EntityFields. */
export const ENTITY_FIELDS = [
  "id", "kind", "name", "aliases", "relation", "summary", "summary_rule_version", "first_seen_on", "last_seen_on",
  "mention_count", "entry_count", "merged_into_id", "archived_at", "user_edited_at", "created_at", "updated_at",
] as const satisfies readonly (keyof EntityFields)[];
export type MentionRow = Selectable<MentionsTable>;
export type ExtractedItemRow = Selectable<ExtractedItemsTable>;
export type LinkRow = Selectable<LinksTable>;
export type SuggestionRow = Selectable<SuggestionsTable>;
export type TaskRow = Selectable<TasksTable>;
export type EventRow = Selectable<EventsTable>;
export type ReminderRow = Selectable<RemindersTable>;
export type TrackGroupRow = Selectable<TrackGroupsTable>;
export type TrackRow = Selectable<TracksTable>;
export type TrackDayRow = Selectable<TrackDaysTable>;
export type LetterRow = Selectable<LettersTable>;
export type ChapterRow = Selectable<ChaptersTable>;
export type DecisionRow = Selectable<DecisionsTable>;
export type ImportRow = Selectable<ImportsTable>;
export type ImportItemRow = Selectable<ImportItemsTable>;
