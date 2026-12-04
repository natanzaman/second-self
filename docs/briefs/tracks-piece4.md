# Brief: Tracks piece 4, entries tick tracks

Written 2026-12-04 by the orchestrating session. Natan said go on 2026-12-04. Worktree:
`.claude/worktrees/piece4`, branch `claude/project-thread-dp94ix` (from origin/main 7683cbc).

## Natan's words (the requirement)

> if a user says they went to the gym, then I think we should intelligently notice that ... and
> then like probably mark it off ... if they hadn't talked to us in a while and they said like,
> oh, I went to the gym yesterday, like you should mark yesterday. Maybe you should also make it
> like a really cool pop-up suggestion, like when the session is over ... (live during audio is
> for the future) ... like, oh, look, you went to the gym today. Do you want to update ... today's
> tracker. And anything that's like definitely closed, done, complete, yeah, for sure, you can
> resolve them. And then also please make sure that ... when we resolved, everything was
> completed appropriately ... It wasn't accidentally closed without any open items.

Design decision 3 of `docs/decisions/0008-tracks.md` already says: journal entries tick a track
only when certain, with undo (same rule as the evening match for tasks).

## Goal

1. Pass 7 (`apps/api/src/pipeline/propose.ts`, "the evening match") also matches what an entry
   says was done against the owner's active **daily, weekly and avoid** tracks, on **the day it
   happened** (the item's `when` words, resolved from the entry date with `resolveWhen`; no day
   words = the entry date).
2. **Certain** matches are applied at once, with Undo. **Probable** matches (for tracks and, new,
   for open tasks and planned schedule items) become a pending inbox suggestion of a new kind,
   `done_check`, that the owner confirms or dismisses. Nothing probable is ever applied by itself.
3. The app shows a pop-up (a sheet) when an entry the owner just captured on this device
   finishes processing and it ticked or closed something, or has done_checks: "From what you just
   said": each applied tick/close with Undo, and each check ("Looks like you went to the gym
   yesterday. Mark Gym?" Yes / Not really). If not seen, checks stay in the inbox and applied
   ticks stay visible on the track day / task with their passage and undo.
4. Nothing is closed wrongly:
   - An entry never closes a **goal track** and never changes a track's status. A goal's steps are
     tasks and may be closed by the existing task match, which closes only that task.
   - An entry never overwrites a day the owner marked themself (`track_days.source = 'you'`), and
     never turns a kept day into slipped or the reverse. An existing entry mark for the same day
     is left as it is (said twice: nothing changes).
   - An **avoid** track is never ticked automatically, either way: "I had coffee at 4" (a slip)
     or "no coffee today" (kept) only ever become a `done_check`.
   - A day before the track's `started_on`, after the owner's today, or older than
     `track_match_days_back` (rulebook param, 7) before the entry date: no tick, no check.
   - Entries older than `max_entry_age_days` change nothing (existing rule; keep it).
   - A daily track with a count (`target_per_day`, `unit`): a certain match that states an
     amount in the track's unit sets `amount` (e.g. "read 20 pages" on "Read, 10 pages a day");
     without an amount it is a done_check, not a tick (kept/amount semantics: read
     `domain/tracks.ts`).
   - Undo restores exactly the state before: an entry-made track day row is deleted (it never
     overwrote anything); a journal-closed task/event goes back to open/planned. Undo of
     something the owner has since changed by hand does nothing and says so (409).
   - Every applied tick/close points to the moment that says so (`track_days.moment_id`,
     `source = 'entry'`; tasks/events already have `done_moment_id`, `done_source = 'journal'`).

## Versioning (must)

Add `apps/api/rulebooks/propose/v4.yml`: copy v3 exactly, then add params gating everything new
(`track_matching: true`, `track_match_days_back: 7`, `done_checks: true`) and a new
`match_instructions` that also covers tracks (targets with keys like `track:5`, the shape, and for
avoid tracks the thing to stop; certainty rules: "certain" only when the entry plainly says that
very habit was done on a day; ask also for `amount` when a number in the track's unit is said,
and for avoid tracks whether the entry says it was kept or slipped). Under propose@1..3 the pass
behaves exactly as before (no track targets, probable matches dropped as now). Extend
`DONE_MATCH_SCHEMA` only through a new schema constant used by v4 (e.g.
`DONE_MATCH_SCHEMA_WITH_TRACKS` with `amount` number|null and `state` "kept"|"slipped"|""), so
v1-v3 send the same schema as before. `extract` is unchanged (accomplishments already carry
`when` and `tense`).

## Contract (`packages/shared`, change first)

- `SuggestionKind` gains `"done_check"`. Its proposal: `{ target: "track" | "task" | "event",
  target_id, day (ISODate, for a track), state?: "kept" | "slipped", amount?: number | null,
  target_title }`. Title is a friendly question/line built in code ("Went to the gym yesterday"),
  quote is the passage.
- Accepting a done_check applies it with the same rules as a certain match (it may be refused,
  409, if the owner has since marked that day or closed the task); dismissing does nothing.
- A way for the app to get what an entry changed: e.g. `GET /api/entries/:id/changes` ->
  `{ ticks: [{ kind: "track_day" | "task" | "event", id, track_id?, day?, title, quote, undone:
  boolean }], checks: Suggestion[] }`, and `POST /api/entries/:id/changes/undo` with
  `{ kind, id }` (or per-resource undo routes, your call; keep it in shared types). Record
  applied track ticks in the pass output (like `evening_match.matched`) so the history is in
  `pipeline_runs`.
- Track day view (`TrackDay` or what `domain/tracks.ts` returns) exposes `source` and the passage
  (`moment: { moment_id, entry_id, quote } | null`) so the track screen can show "from your
  journal" and Undo.

## App

- `apps/app/src/screens/Capture.tsx` (the recent entries list is there): when an entry made in
  this session goes from processing to ready, fetch its changes; if any, open a sheet (reuse
  `screens/Sheet.tsx`) titled warmly but plainly. Rows: applied ones with Undo; checks with
  Yes / Not really (accept / dismiss the suggestion). Theme tokens only; no new colours (the
  record colour means recording only; the marker colour means an uncertain word only).
- Inbox (`screens/Inbox.tsx` / `SuggestionBlock.tsx`): render `done_check` suggestions (Yes /
  Not really), so a missed pop-up is not lost.
- Track screen (`screens/Track.tsx`, `screens/tracks/*`): a day marked by an entry shows its
  passage and an Undo.
- `apps/app/AGENTS.md`: never trust remembered Expo APIs; follow existing patterns in the repo.

## Files you may edit / create

- `packages/shared/src/*.ts` (tracks, suggestions, entries contracts)
- `apps/api/rulebooks/propose/v4.yml` (new)
- `apps/api/src/ai/extraction-schemas.ts`, `apps/api/src/pipeline/propose.ts`,
  `apps/api/src/domain/tracks.ts`, `apps/api/src/domain/suggestions.ts`,
  `apps/api/src/domain/actions.ts`, `apps/api/src/http/routes/*.ts` (only those you need),
  a new migration `apps/api/migrations/0NN_*.sql` only if a column or check must change (check
  the last number on disk; e.g. the suggestions kind CHECK constraint, if there is one)
- tests: `apps/api/test/track-ticks.test.ts` (new) and existing tests only to keep them true
- app: the screens named above, `apps/app/src/lib/*` (new helpers allowed), a new
  `apps/app/src/screens/tracks/EntryChanges.tsx` (or similar)
- browser check: `apps/app/e2e/tracks-ticks.cjs` (new), modelled on `e2e/tracks-offer.cjs`
- docs: `docs/how-it-works/02-extraction-and-inbox.md`, `apps/api/README.md` (pipeline / rulebook
  section)

Do not edit `docs/STATUS.md`, `docs/OPEN_ITEMS.md`, `docs/FINDINGS.md`, `docs/progress.md`; the
orchestrator does. Never stage, commit or push.

## Tests that must exist (each seen failing first where it guards a rule)

Using the local model stand-in the existing propose/track-offers tests use:
1. "went to the gym" on entry date D, active daily track Gym: certain -> track day D kept,
   source entry, moment id set; pass output records it.
2. "went to the gym yesterday" -> day D-1. Day before `started_on` -> nothing. Day older than 7
   -> nothing. Entry older than 14 days -> nothing.
3. Owner already marked that day (either state) -> unchanged, no check.
4. Avoid track, certain slip or kept -> a done_check, never a track day.
5. Probable -> done_check (track, task, event); accept applies; dismiss does nothing; accept
   after the owner changed it by hand -> 409 and nothing changed.
6. Goal track: an entry never changes the goal's status; closing one step leaves the other steps
   and the goal open.
7. Undo of a tick deletes exactly that row; undo of a journal-closed task reopens it; undo after a
   hand change -> 409.
8. propose@3 forced: no track targets in the model input, schema unchanged, no done_checks.
9. Weekly and daily-with-amount cases; same entry saying it twice -> one tick.
10. Re-running the pass (retry) does not tick twice or make a second check.

## Commands

```sh
cd /home/claude/second-self/.claude/worktrees/piece4
npm install            # first time in this worktree
TEST_DATABASE_URL=postgres:///second_self_piecefour_test npm test
npm run typecheck
npm run build
apps/app/e2e/run.sh tracks-ticks.cjs
```

Postgres runs locally (`service postgresql start` if down). No real model calls; no network.

## Report

1. What changed, by file. 2. Tests added and the check results (counts). 3. Open questions and
anything you chose that the brief left open. 4. Anything not done.
