import { z } from "zod";
import type { ISODate, ISODateTime } from "./domain";

// Core memories, made by hand: "remember this".
//
// A core memory is one sentence about you, standing on the passages it came
// from. In phase 3 the memory core will also build them itself, with levels
// set by a rubric. Until then there are two ways one comes to be: you mark a
// passage, or you accept a goal in the inbox. Nothing here is automatic.
//
// No belief without evidence: a core memory is always made from a passage, and
// the last passage under one cannot be taken away. The core counts and quotes;
// it never concludes anything about you.

export const MEMORY_KINDS = ["identity", "interest", "goal", "habit", "relationship", "project", "opinion", "accomplishment", "blocker", "pattern"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** The kinds in plain words, for the interface. */
export const MEMORY_KIND_NAMES: Record<MemoryKind, string> = {
  identity: "About you",
  interest: "Interest",
  goal: "Goal",
  habit: "Habit",
  relationship: "Relationship",
  project: "Project",
  opinion: "Opinion",
  accomplishment: "Something done",
  blocker: "In the way",
  pattern: "Pattern",
};

/**
 * Importance, from the spec:
 *   4 Defining    values, long-running dreams, closest people
 *   3 Active      live right now
 *   2 Background  true but quiet
 *   1 Passing     mentioned once or twice
 *   0 Archive     faded or replaced
 */
export const MEMORY_LEVELS = [4, 3, 2, 1, 0] as const;
export type MemoryLevel = (typeof MEMORY_LEVELS)[number];

export const MEMORY_LEVEL_NAMES: Record<MemoryLevel, string> = { 4: "Defining", 3: "Active", 2: "Background", 1: "Passing", 0: "Archive" };

/** The levels you can set by hand. Passing is for what has no core memory yet; Archive is reached by archiving. */
export const SETTABLE_LEVELS = [4, 3, 2] as const;
export type SettableLevel = (typeof SETTABLE_LEVELS)[number];

export const LIFE_CYCLES = ["candidate", "active", "fading", "archived", "contradicted"] as const;
export type LifeCycle = (typeof LIFE_CYCLES)[number];

export const VERDICTS = ["confirmed", "corrected", "rejected"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const EVIDENCE_STANCES = ["supports", "contradicts"] as const;
export type EvidenceStance = (typeof EVIDENCE_STANCES)[number];

/** How a core memory came to be: you marked a passage, or you accepted a goal in the inbox. */
export type MemoryOrigin = { by: "you" } | { by: "goal"; suggestion_id: number | null };

export interface CoreMemory {
  id: number;
  /** One sentence, in your words. */
  statement: string;
  kind: MemoryKind;
  level: MemoryLevel;
  level_name: string;
  /** Why it sits at this level, in a sentence. */
  level_reason: string | null;
  /** The rules that set the level: "manual" when you did. */
  rule_version: string | null;
  life_cycle: LifeCycle;
  verdict: Verdict | null;
  /** The days of the earliest and latest passages that support it. */
  first_seen_on: ISODate | null;
  last_seen_on: ISODate | null;
  evidence_count: number;
  origin: MemoryOrigin;
  created_at: ISODateTime;
  updated_at: ISODateTime;
}

/** Shown on a moment that backs a core memory (single entry only). */
export interface MemoryRef {
  id: number;
  statement: string;
  archived: boolean;
}

/** One reason a core memory stands: a passage, quoted exactly. */
export interface Evidence {
  id: number;
  stance: EvidenceStance;
  quote: string;
  /** Your line on why this passage counts. */
  note: string | null;
  moment_id: number;
  entry_id: number;
  input_id: number;
  occurred_on: ISODate;
  /** False once the entry has been read again and this moment replaced; the passage is still kept. */
  current: boolean;
  created_at: ISODateTime;
}

/** Every change of level: old, new, the reason and the rules. */
export interface LevelChange {
  id: number;
  old_level: MemoryLevel | null;
  new_level: MemoryLevel;
  reason: string;
  rule_version: string;
  created_at: ISODateTime;
}

/** GET /api/memories?kind&archived -> CoreMemoryList. Most recently supported first. Archived ones only with archived=1. */
export interface CoreMemoryList {
  memories: CoreMemory[];
  /** How many are archived, so the way to them can say so. */
  archived_count: number;
}

/** GET /api/memories/:id, and every change below -> CoreMemoryDetail */
export interface CoreMemoryDetail {
  memory: CoreMemory;
  /** Oldest first. */
  evidence: Evidence[];
  /** Oldest first. */
  level_changes: LevelChange[];
}

const quote = z.string().max(4000).optional();
const note = z.string().max(500).nullable().optional();

/**
 * POST /api/memories -> CoreMemoryDetail (201). Made from a passage, always.
 * `quote` must be part of the moment's text (spacing aside); without it, the whole moment is the quote.
 */
export const createMemoryRequest = z.object({
  moment_id: z.number().int().positive(),
  statement: z.string(),
  kind: z.enum(MEMORY_KINDS),
  quote,
  note,
});
export type CreateMemoryRequest = z.input<typeof createMemoryRequest>;

/** POST /api/memories/:id/evidence -> CoreMemoryDetail (201; 200 when that passage was already there). */
export const addEvidenceRequest = z.object({
  moment_id: z.number().int().positive(),
  quote,
  note,
  stance: z.enum(EVIDENCE_STANCES).optional(),
});
export type AddEvidenceRequest = z.input<typeof addEvidenceRequest>;

/** PATCH /api/memories/:id -> CoreMemoryDetail. `archived: true` archives it; `false` brings it back at the level it had. */
export const updateMemoryRequest = z.object({
  statement: z.string().optional(),
  kind: z.enum(MEMORY_KINDS).optional(),
  level: z.union([z.literal(4), z.literal(3), z.literal(2)]).optional(),
  archived: z.boolean().optional(),
});
export type UpdateMemoryRequest = z.input<typeof updateMemoryRequest>;

/** PATCH /api/memories/:id/evidence/:evidence_id -> CoreMemoryDetail. Your note on one passage; null clears it. */
export const updateEvidenceRequest = z.object({ note: z.string().max(500).nullable() });
export type UpdateEvidenceRequest = z.input<typeof updateEvidenceRequest>;

/** DELETE /api/memories/:id/evidence/:evidence_id -> CoreMemoryDetail. 409 `last_evidence` for the only passage left. */
