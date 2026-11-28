export type EntryKind = "text" | "voice" | "photo" | "video";
export type InputKind = "text" | "audio" | "image" | "video";
export type EntryStatus = "saved" | "processing" | "ready" | "failed";

export interface Uncertain {
  start_char: number;
  end_char: number;
  text: string;
  reason: string;
}

export interface Transcript {
  id: number;
  version: number;
  source: "typed" | "machine" | "user";
  text: string;
  uncertain: Uncertain[];
  timed: boolean;
  created_at: string;
  current: boolean;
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
}

export interface EntryInput {
  id: number;
  kind: InputKind;
  role: "original" | "addition";
  position: number;
  status: "stored" | "processing" | "transcribed" | "failed";
  status_detail: string | null;
  duration_ms: number | null;
  added_at: string;
  media_url?: string;
  playback_url?: string;
  filename?: string;
  content_type?: string;
  byte_size?: number;
  transcript?: Transcript | null;
  moments?: Moment[];
}

export interface Entry {
  id: number;
  kind: EntryKind;
  origin: "live" | "imported";
  occurred_on: string;
  occurred_at: string | null;
  uploaded_at: string;
  status: EntryStatus;
  status_detail: string | null;
  preview: string | null;
  archived: boolean;
  moment_count: number;
  uncertain_count: number;
  labels?: string[];
  inputs: EntryInput[];
}

export interface PipelineRun {
  id: number;
  asset_id: number | null;
  pass: string;
  rule_version: string;
  trigger: string;
  status: "running" | "succeeded" | "failed" | "skipped";
  provider: string | null;
  model: string | null;
  input: unknown;
  output: unknown;
  usage: Record<string, number>;
  cost_usd: number | null;
  error: string | null;
  started_at: string;
  duration_ms: number | null;
}

export interface SearchResult extends Moment {
  highlight: { text: string; hit: boolean }[];
  matched: "words" | "meaning";
  input_id: number;
  entry: { id: number; kind: EntryKind; occurred_on: string; occurred_at: string | null };
}

export interface SessionState {
  state: "setup_required" | "signed_out" | "signed_in";
  setup_token_required: boolean;
  user: { email: string; recovery_codes_left: number } | null;
  csrf_token: string;
}

export interface Status {
  models: Record<"speech_to_text" | "vision" | "llm" | "embedding", { provider: string; model: string } | null>;
  storage: string;
  rulebooks: { pass: string; version: number; notes: string | null }[];
  counts: { entries: number; archived: number; moments: number; waiting: number; failed: number };
  spend_usd: number;
}
