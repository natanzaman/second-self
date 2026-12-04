# Extraction and the inbox

Last verified: 2026-12-04

## What it does
Reads each captured entry for people, places, projects and interests and for events, accomplishments, intentions and self-descriptions, then proposes suggestions the owner decides on. Full detail: "The passes", "The inbox, and what comes of it", "Core memories, by hand", "Tracks" and "Reminders and notifications" in `apps/api/README.md`.

## Steps
1. `extract`: finds mentions and intentions in each moment; every quote is checked against the moment's own text (language model; skipped without one).
2. `resolve`: matches each mention to a known entity by name, alias or relation; asks the model when a name only resembles one; asks the owner (an inbox question) when it cannot tell.
3. `connect`: embeds moments, links entities mentioned together, keeps each entity's summary sheet current.
4. `propose`: turns intentions into suggestions (task, reminder, schedule item, goal, and from `propose@3` an offer to start a track) by its rulebook; marks an open task or planned item done when an entry certainly says so.
5. The owner decides in the inbox: accept (optionally with edits) makes the thing (`tasks`, `events`, `reminders`, a goal's `core_memories` row with its first step as a task, a track offer's `tracks` row); dismiss, answer and reopen (undo) complete the set.
6. Relative dates count from the entry date; changing an entry's date re-reads it (extract and propose again).

## Files involved
- `apps/api/src/pipeline/` (`extract.ts`, `resolve.ts`, `connect.ts`, `propose.ts`), `apps/api/src/domain/`, `apps/api/rulebooks/{extract,resolve,connect,propose}/vN.yml`, `packages/shared/src/phase2.ts`, `packages/shared/src/memories.ts`, `packages/shared/src/tracks.ts`.

## Invariants
- Nothing becomes a task, schedule item, reminder, track or core memory without the owner accepting or making it.
- Every decision stays on the suggestion beside its `rule_version`; reopen puts aside what accepting made, never deletes it.
- A used rulebook version never changes; new behaviour goes in `vN+1.yml`, gated on its params.

## Failure modes
- No language model for a pass (`AI_LLM_<PASS>=none`): segment falls back to rules, extract records a skipped run, resolve leaves names to the owner, no summary sheets, nothing marked done.
- Over the monthly budget (`AI_MONTHLY_LIMIT_USD`): extract, connect's embeddings and sheets, and propose's done-match wait (nothing half-written); resolve decides by name alone and unclear names become owner questions; "Try again" does what waited.
- Deciding something already decided is `409 already_decided`; an answer cannot be reopened (`409 not_reversible`).
