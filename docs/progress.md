# Progress log
Append-only work log: add entries with `cat >>`, never rewrite the file.
Entries up to 2026-12-04 are in docs/archive/progress-local-setup.md.

## 2026-12-04 Tracks piece 4: entries tick tracks
What: propose@4 (rulebooks/propose/v4.yml). The evening match also matches things done against active daily, weekly and avoid tracks on the day it happened ("yesterday" counts from the entry date). Certain matches tick that day (source entry, moment_id, undo); probable matches on tracks, tasks and schedule items become `done_check` suggestions (Yes / Not really). An avoid track is never ticked: a slip said is asked about, a kept day asks nothing. Goals are never matched or closed by an entry; a day the owner marked is never overwritten. New routes GET /api/entries/:id/changes and POST /api/entries/:id/changes/undo. The app shows a "From what you just said" pop-up on Capture when an entry made there finishes, and done checks in the inbox; a track day marked by an entry shows its passage and Undo.
Why: Natan said go on 2026-12-04 and described the pop-up and "only resolve what is definitely done".
Checks: npm test 581 API + 59 app passing (13 new in track-ticks.test.ts, guard tests seen failing under mutations), typecheck clean, build clean, apps/app/e2e/tracks-ticks.cjs 8/8.
Not verified: a real model on propose@4 (OI-18); the pop-up on the iPhone (OI-19). No separate review (Natan's rule of 2026-12-04: none unless asked or very highly recommended).
Brief: docs/briefs/tracks-piece4.md.

## 2026-12-04 Tracks piece 4: live check
What: apps/app/e2e/track-ticks-live.cjs, 8 test sentences (no journal text) against 8 seeded tracks and one task, on the Mac with claude-opus-5-5 and a throwaway database (second_self_trackticks, port 5433; dropped after). Result: Gym ticked today; Run ticked yesterday; Read ticked today with amount 20; the coffee slip became a check on the avoid track (no day written); the landlord email closed the task (done, from the journal); "never got round to it" and "some point last week" changed nothing; the bike sentence became a check, not a tick; the goal track was untouched. Cost $0.271.
Script bug found and fixed: check 5 read only open tasks, so a closed task looked missing; it now also reads status=done.
Not verified: the pop-up on the iPhone (OI-19).

## 2026-12-23 Whole-app review by Fable 5.2: app-side fixes
What: four Fable reviewers read the whole repository (42 findings, docs/reports/review-2026-12-23-fable.md). About 30 app-side fixes in apps/app (outbox and recorder data-loss paths, capture panels, Entry, Today, Track, Timeline, the entry-changes sheet, Inbox, touch targets, the service worker's offline page). Server findings went to the Opus review thread; apps/api is untouched here.
Why: Natan asked for a Fable review and an Opus review of the whole app on 2026-12-23.
Checks: app unit tests 102 passing (43 new), typecheck clean for all three packages, build clean.
Not verified: API tests and every e2e browser check (the cloud container had no pgvector); nothing on a phone; component fixes have no rendering test. No fix re-check ran (time limit of the session).
Plan (M, by subchat-orchestrator, claude-fable-5-2 effort unknown): review by area in parallel, fix app-side findings in disjoint files, server findings to the Opus thread.
Built (by implementer, claude-opus-5-6 medium; implementer, claude-opus-5-6 high; subchat-orchestrator, claude-fable-5-2 effort unknown):
Reviewed (by code-reviewer, claude-fable-5-2 unknown, L, final): 42 findings (5 serious, 20 bug, 17 minor); about 30 fixed, 0 rejected; proof none; re-check none

## 2026-12-23 Whole-app review by Fable 5.2: second round
What: 12 more app fixes: sign-out clears the draft, local reminders, the export zip and the web push subscription, says when the server could not be told and does not sign back in from a live cookie; Page save double tap; a refused device write keeps the words or pages and says so; Entry's add-a-recording no longer starts with no handle; `LinkText` 45pt target; the iOS date sheet for VoiceOver; ReminderSettings loading and failure lines; Today does not move to the new day while a form is open; a failed month change on a track goes back and says so; a late sheet reply only reaches its own entry.
Checks: app unit tests 109 passing, typecheck clean, build clean. Browser checks installed.cjs, tracks-ticks.cjs, phase2-screens.cjs and tracks.cjs pass. journey.cjs stops where it needs a speech model (none configured in the container). API: 578 of 581 pass; the 3 failures are in server code this branch does not touch (OI-24).
Not verified: nothing on a phone; component fixes have no rendering test; no fix re-check.
Built (by implementer, claude-opus-5-6 medium; subchat-orchestrator, claude-fable-5-2 effort unknown):
