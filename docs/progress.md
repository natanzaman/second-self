# Progress log
Append-only work log: add entries with `cat >>`, never rewrite the file.
Entries up to 2026-12-04 are in docs/archive/progress-local-setup.md.

## 2026-12-04 Tracks piece 4: entries tick tracks
What: propose@4 (rulebooks/propose/v4.yml). The evening match also matches things done against active daily, weekly and avoid tracks on the day it happened ("yesterday" counts from the entry date). Certain matches tick that day (source entry, moment_id, undo); probable matches on tracks, tasks and schedule items become `done_check` suggestions (Yes / Not really). An avoid track is never ticked: a slip said is asked about, a kept day asks nothing. Goals are never matched or closed by an entry; a day the owner marked is never overwritten. New routes GET /api/entries/:id/changes and POST /api/entries/:id/changes/undo. The app shows a "From what you just said" pop-up on Capture when an entry made there finishes, and done checks in the inbox; a track day marked by an entry shows its passage and Undo.
Why: Natan said go on 2026-12-04 and described the pop-up and "only resolve what is definitely done".
Checks: npm test 581 API + 59 app passing (13 new in track-ticks.test.ts, guard tests seen failing under mutations), typecheck clean, build clean, apps/app/e2e/tracks-ticks.cjs 8/8.
Not verified: a real model on propose@4 (OI-18); the pop-up on the iPhone (OI-19). No separate review (Natan's rule of 2026-12-04: none unless asked or very highly recommended).
Brief: docs/briefs/tracks-piece4.md.
