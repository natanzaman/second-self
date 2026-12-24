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

## 2026-12-24 Speed: first load, job queue, queries, long entries
Plan (L, by subchat-orchestrator, claude-opus-5-6 effort unknown): measure, then fix the largest costs, behaviour unchanged.
What: (1) the app imports constants from `@second-self/shared/values`, free of zod; `apps/app/scripts/finish-web-export.mjs` writes Brotli and gzip siblings and preloads the two layout chunks; the API serves the siblings. (2) pg-boss LISTEN/NOTIFY with a 10 s backstop (a retry may start up to 10 s late; if the listener cannot start, workers poll every second as before). (3) Batched and narrower queries, migration 012 (two indexes). (4) Instructions are cached when a run makes several calls; cache tokens are recorded and priced; prices for the 5.6 models. (5) From the review: a run records every paid call it made, also answers it threw away and embeddings; the service worker copies the shell before the page reads it.
Measured on a made-up 3,000-entry database: summary lookup 50 to 0.5 ms, inbox 11.5 to 4.9 ms (32 to 8 queries), people list 42 to 21 ms, entity counts 23 to 2 ms, month spend 5 to 0.5 ms. Idle queries 15.6 to 2.35 a second. Entry details, suggestions, entity sheets, lists and links compared identical, old code against new.
Reviewed (by code-reviewer, claude-opus-5-6 high, L, risky): 5 findings (0 serious, 1 bug, 4 minor); 4 fixed, 1 open (no test for a listener that cannot start at boot). Fix re-check: 1 new finding (embedding cost), fixed, and tests added for the index and the service worker.
Not verified: prompt caching against the live Claude API (OI-20); a real cron tick under NOTIFY; the service worker fix in a browser.

## 2026-12-24: Opus review of the whole server, and its fixes
- Uploads: files with names outside Latin-1 open again; a file is synced to disk before it is confirmed; a slow duplicate cannot replace an attached original; one upload cannot go to two entries. Shutdown is bounded (`src/shutdown.ts`).
- Pipeline: a job no longer outruns its own commit; entries that could not be queued are marked failed; `pipeline.sweep` (every 15 minutes) marks entries stuck over 1 hour with no live job, and runs left running over 4 hours, as failed. Refused, cut-off and fallback model calls count in the budget (`usage.unpriced_calls` counts those with no known price). ffmpeg stops after 30 minutes, ffprobe after 1. A whole-file AssemblyAI transcript is part -1 (0 before).
- Journal logic: an undo is remembered (`undone_matches`, migration 013); correcting an entry moves or removes its automatic ticks and closes; concurrent edits, merges and additions no longer overwrite each other; withdrawn identity questions come back; clock-change times are right west of UTC.
- Backups: a missing original makes the run partial, not succeeded.
- Sign-in: after 10 wrong app codes sent with the right password in 15 minutes, app codes stop until the count falls; recovery codes still work.
- Reviewed by four Opus reviewers, re-checked by two. Not verified: a real power loss, a real bucket, Render's proxy chain.

## 2026-12-24 Motion layer
What: `apps/app/src/ui/Motion.tsx` with its numbers in `motionValues.ts` (React Native `Animated`, transform and opacity only, still under reduced motion): buttons give with a spring, the phone tab indicator slides, a screen eases in when you arrive at a place, a look change fades in, an opened section eases in, the native stack fades. Second set: `Tap.tsx` (rows, cards, look swatches), `Pop.tsx` (ticks in Tracks and Today), `Key.tsx` (the big key springs, a ring breathes while recording, the dot pops). `apps/app/e2e/motion-tour.cjs` films a tour. How it works: `docs/how-it-works/04-motion.md`.
Why: Natan asked for smoother animations and interactions on 2026-12-24, in all twelve looks.
Checks: typecheck clean, build clean, app unit tests 85 passing (26 new), API tests 578 of 581 before main's speed work came in (it repairs the 3, F-2026-12-24-3) and 605 of 605 after, browser checks looks.cjs 52/52, phase2-screens.cjs 46/46, tracks.cjs 36/36; journey.cjs saved its voice, written and page entries and then stopped where it needs a speech model, which this container does not have.
Review: one full review of the first set, 5 findings (2 bugs, 3 small), all fixed, tests first for the three code ones.
Not verified: anything on a phone (OI-20); the looks other than the five in the film were not looked at one by one, though nothing reads a colour outside the look.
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

## 2026-12-24 Whole-app review by Fable 5.2: merged to main
What: main (speed work, 3ee2e80) merged into the review branch; conflicts were docs and `apps/app/public/sw.js` (kept the version that also opens the kept app on a 502 to 504). Open items renumbered to OI-25 to OI-27; OI-24 dropped (the speed work repaired those tests).
Why: Natan said yes to merging tonight's work as each piece passes its checks (2026-12-23, 7:57 PM PT).
Checks on the combined code: npm test 605 API + 118 app passing, typecheck clean, build clean; browser checks installed.cjs, tracks-ticks.cjs, phase2-screens.cjs, tracks.cjs and smoke.cjs pass.
Not verified: journey.cjs (needs a speech model); nothing on a phone; no fix re-check.


## 2026-12-24 A new authenticator app for a lost phone (OI-45)
What: the password and a recovery code set up a new authenticator app, from the sign-in screen ("Lost your phone?") and from Settings: `POST /api/authenticator` (changes nothing) and `POST /api/authenticator/confirm` (new secret, 8 new recovery codes, every session ended, this client signed in afresh, all in one transaction). It also works when the stored secret cannot be decrypted. The app no longer takes a request refused with the replaced session as being signed out. Decision 0009. Why: a lost phone was a permanent lockout once the recovery codes ran out; Natan approved it on 2026-12-24. Checks: `test/new-authenticator.test.ts` in the API (21) and the app (8), and `account-security.cjs` in a browser. Not verified: nothing on a phone; the full API suite was left to the orchestrator.

## 2026-12-24 Look back, letters, chapters, decisions, wall, book, filters, quick jump, Listen back, cues
What: eleven features asked for as "deaming and research for new features", listed in `docs/how-it-works/05-look-back.md`. Migrations 014 and 015 (012 and 013 belong to other branches of the same evening).
Why: research says people underrate how much they will enjoy meeting ordinary days again; the ranked list and sources: https://claude.ai/artifact/BxAztCyBW4aZaYBa7bQ4ph
Reviews: Opus 5.6 on the look back piece (8 findings) and on the server (7), Fable 5.2 on the app (10). Fixed with tests except the ones in OI-50, OI-52, OI-54 and OI-56; the export of sealed letters is kept (OI-57). The fixes themselves had no second look.
Checks, joined with all of the evening's other work: 790 API and 269 app tests, typecheck and build; browser checks look-back, keepsakes, find, listen, tracks and phase2-screens.
Not verified: anything on an iPhone; echoes on real entries (OI-50).

## 2026-12-24 New authenticator app: review fixes (OI-46 closed)
What: (1) a request already in flight when the authenticator or the password is replaced writes nothing afterwards: new recovery codes, a new password, signing other devices out, sign-in's session and a device's registration are written in one transaction that locks the account and checks that the secrets (and the session) they were allowed by still stand. (2) A lost confirm reply, or a page closed on the codes, no longer leaves the owner unaware that the old recovery codes are dead: the app says so and keeps a note until new ones are saved. (3) "Back to signing in" is gone while the confirm is on its way. (4) The switch stops notifications to every device; a device that had them on registers again by itself after the switch or its next sign-in. Why: the Opus review of the new-authenticator flow. Checks: `test/new-authenticator.test.ts` in the API, `test/new-authenticator-screen.test.ts` in the app, `account-security.cjs` in a browser. Not verified: nothing on a phone.

## 2026-12-24 Sign-in count: a success could stay counted as a failure
What: `Throttle.reserve` read the clock twice; when the millisecond changed in between, `release` did not find the hit. It now uses one reading. Regression test in `apps/api/test/throttle.test.ts`, seen failing first.
Why: GitHub's checks on main `e545060` (the new authenticator app) failed on it by chance, which held that deploy; the same commit passed on its branch.

## 2026-12-24 Import from Day One and Apple Journal
Plan (L, by planner, claude-opus-5-6 high): save free, then optionally read with AI under a dollar limit.
Built (by implementer, claude-opus-5-6 medium; subchat-orchestrator, claude-opus-5-6 effort unknown).
What: `docs/how-it-works/06-import.md`; migration 016; decision 0010; brief `docs/briefs/import-journals.md`.
Not verified: a real export from either app; the Docker image; an iPhone; a paid reading (tests use stand-in models).
Reviewed (by code-reviewer, claude-opus-5-6 high, L, risky, final): 6 findings (0 serious, 2 bug, 4 minor); 6 fixed, 0 rejected; proof none; re-check pass. No separate closure pass: the orchestrator reran the whole suite and the browser check at the fixed tree instead.
Checks at 8ab2b19: 1,027 API (1 skipped, needs a HEIC decoder) and 333 app tests, typecheck, build, `import.cjs`.
