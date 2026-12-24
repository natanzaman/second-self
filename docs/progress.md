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

## 2026-12-24 Motion layer
What: `apps/app/src/ui/Motion.tsx` with its numbers in `motionValues.ts` (React Native `Animated`, transform and opacity only, still under reduced motion): buttons give with a spring, the phone tab indicator slides, a screen eases in when you arrive at a place, a look change fades in, an opened section eases in, the native stack fades. Second set: `Tap.tsx` (rows, cards, look swatches), `Pop.tsx` (ticks in Tracks and Today), `Key.tsx` (the big key springs, a ring breathes while recording, the dot pops). `apps/app/e2e/motion-tour.cjs` films a tour. How it works: `docs/how-it-works/04-motion.md`.
Why: Natan asked for smoother animations and interactions on 2026-12-24, in all twelve looks.
Checks: typecheck clean, build clean, app unit tests 85 passing (26 new), API tests 578 of 581 (the 3 failures are in API code this branch does not touch, F-2026-12-24-4), browser checks looks.cjs 52/52, phase2-screens.cjs 46/46, tracks.cjs 36/36; journey.cjs saved its voice, written and page entries and then stopped where it needs a speech model, which this container does not have.
Review: one full review of the first set, 5 findings (2 bugs, 3 small), all fixed, tests first for the three code ones.
Not verified: anything on a phone (OI-20); the looks other than the five in the film were not looked at one by one, though nothing reads a colour outside the look.
