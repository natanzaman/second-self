# Open items

The one list of unfinished work. One line each: id, date added, an action an agent can take, and a link to the finding or decision it came from. Delete an item when it is done.

Sources: `docs/archive/HANDOFF.md` ("Waiting on Natan", "Known gaps") and `docs/archive/progress-local-setup.md` (log entries named below).

## Build work
- OI-20 (2026-12-24): the motion layer (`apps/app/src/ui/Motion.tsx`) has run only in the browser; check the stack fade, the press spring and the screen entrance on the iPhone. From: docs/progress.md "Motion layer".
- OI-19 (2026-12-04): the after-entry pop-up ("From what you just said") has run only in the browser, not on the iPhone. From: docs/progress.md "Tracks piece 4".
- OI-9 (2026-11-29): a voice recording killed mid-way on the iPhone may be unreadable (`.m4a` is completed only on stop); `apps/app/src/lib/recorder.native.ts` documents the switch to WAV. A film killed mid-recording is not recoverable. From: docs/archive/HANDOFF.md "Known gaps".
- OI-10 (2026-11-29): sharing a file into the iPhone app is not built (import covers it). From: docs/archive/HANDOFF.md "Known gaps".
- OI-11 (2026-11-29): search stems words as English. From: docs/archive/HANDOFF.md "Known gaps".
- OI-12 (2026-11-29): a file shared into the web app is filed under today, not its own date. From: docs/archive/HANDOFF.md "Known gaps".
- OI-13 (2026-11-29): an AssemblyAI upload whose submit fails, or whose answer is lost, cannot be deleted by the app; the account's retention time (1 day) removes it. From: docs/archive/HANDOFF.md "Known gaps".
- OI-14 (2026-11-29): changing an entry's date while it is still processing is untested. From: docs/archive/HANDOFF.md "Known gaps".

- OI-50 (2026-12-24): the echo cut-off was set for question-to-passage distances, not passage-to-passage; calibrate it on real entries. From: docs/how-it-works/05-look-back.md.
- OI-51 (2026-12-24): Look back, letters, chapters, decisions, Listen back and the book have run only in the browser, not on the iPhone; the letter draft's file code there has only run against a stand-in. From: docs/how-it-works/05-look-back.md.
- OI-52 (2026-12-24): leaving a half-written chapter or decision by the rail, the tabs, browser back or the iPhone swipe does not ask first (`leave()` in `apps/app/src/ui/confirm.ts` would do it in Shell). From: docs/progress.md "Look back".
- OI-53 (2026-12-24): the wall shows full-size photos; it wants thumbnails made at normalize. From: docs/progress.md "Look back".
- OI-54 (2026-12-24): there is no single GET for a letter, chapter or decision, so Today and those pages load whole lists. From: docs/progress.md "Look back".
- OI-55 (2026-12-24): a NUL character in a typed entry's text probably gives a 500 (untested); use `keptText()`. From: docs/progress.md "Look back".
- OI-56 (2026-12-24): the web book is made twice on the server, a finished book stays in the phone's cache until sign-out, and the wall does not release its films. From: docs/progress.md "Look back".
- OI-40 (2026-12-24): after undoing a wrong automatic close, a reminder that had already been sent stays settled; one still to come survives. From: docs/progress.md "Opus review".
- OI-41 (2026-12-24): if two entries both say a task was done and the first is corrected, the task reopens until the second is read again (track days are handed over). From: docs/progress.md "Opus review".
- OI-42 (2026-12-24): an accepted done check that is undone in the inbox is not remembered, so a later re-reading may tick it. From: docs/progress.md "Opus review".
- OI-43 (2026-12-24): one lost original makes every nightly backup "partial" with no way to acknowledge it. From: docs/progress.md "Opus review".
- OI-44 (2026-12-24): on S3 storage only (production uses the disk), a signed upload link can overwrite a file already attached. From: docs/progress.md "Opus review".

## Waiting on Natan
- OI-57 (2026-12-24) [Natan]: a sealed letter hides its text in the app, but the full export includes it, because an export is complete. Confirm or change. From: docs/how-it-works/05-look-back.md.
- OI-3 (2026-11-29) [Natan]: run the iPhone app in the simulator on the Mac, following `docs/archive/handoff-ios-simulator-check.md` (put the result in docs/STATUS.md, not the closed log), then a development build on his iPhone. From: docs/archive/HANDOFF.md "Waiting on Natan" 3.
- OI-2 (2026-11-29): Gemini billing: the key is on the free tier, where Google may use what is sent. Enable billing on its project before real entries, or set `AI_EMBEDDING=openai:text-embedding-3-small`. From: docs/FINDINGS.md F-2026-11-29-1.
- OI-4 (2026-11-29): real entries: a few voice entries and a handwritten page of his own, to compare the speech services (`npm run speech:compare`) and test handwriting for real. From: docs/archive/HANDOFF.md "Waiting on Natan" 2.
- OI-5 (2026-11-29): Deepgram's dashboard: confirm Usage, Logs shows the opt-out as on. From: docs/archive/HANDOFF.md "Waiting on Natan" 4.
- OI-6 (2026-11-29): TestFlight: the build needs his Expo and Apple accounts; bundle id `com.natanzaman.secondself`; API address set in `apps/app/eas.json`. From: docs/archive/HANDOFF.md "Waiting on Natan" 5.
- OI-7 (2026-11-29): the word to start phase 3. From: docs/archive/HANDOFF.md "Waiting on Natan" 6.
- OI-8 (2026-12-03): backups are off until the `BACKUP_*` settings are entered in Render ("Backups" in apps/api/README.md); then a first run against R2. From: docs/archive/HANDOFF.md "What exists".
- OI-15 (2026-12-03): behaviour choice: over the monthly budget, resolve turns unclear names into owner questions instead of pausing; confirm or change. From: docs/archive/progress-local-setup.md "Review findings 1 and 3 to 6 fixed".
- OI-16 (2026-12-04) [agent] a `postgres:///name?sslmode=...` URL with a query string skips the socket expansion (config.ts regex); fix or document -> docs/archive/progress-local-setup.md
- OI-17 (2026-12-03) [Natan] security: check `TRUSTED_PROXY_HOPS=3` against Render's real proxy chain (review: https://claude.ai/artifact/MyLkNi9cuT9UgWyP5ixTL1) -> docs/archive/HANDOFF.md "Not verified"
- OI-20 (2026-12-24) [agent] after the next long recording (over 24 moments), check that its extract run's usage shows `cache_read_input_tokens`; segment's instructions may be under the 512-token minimum and then save nothing -> F-2026-12-24-4
- OI-21 (2026-12-24) [agent] when Claude declines and a fallback model answers, the declined attempt's cost is not counted (`usage.iterations` is not read in `apps/api/src/ai/providers/claude.ts`) -> docs/progress.md "Speed"
- OI-25 (2026-12-23) [agent] app review fixes have unit tests for the pure parts only; add browser checks for: leave Capture while the microphone starts, double Cmd+Enter in Write, a failed correction keeps its text, two done checks answered quickly, sign-out with no connection -> docs/reports/review-2026-12-23-fable.md
- OI-26 (2026-12-23) [agent] `LinkText` now has a 45pt-tall target through padding and a negative margin; where links wrap onto lines 2pt apart (people names in Entry.tsx about line 490, `rowGap: 2` rows in Today.tsx) the lower link covers part of the upper one: check by hand and raise the row gap if taps land wrong. Other targets widened by `hitSlop` still change nothing on the web -> F-2026-12-23-5
- OI-27 (2026-12-23) [agent] left from the app review: phone uploads have no stall guard; the phone push token is not dropped on sign-out; Entry `addNote`/`addFile` show nothing when the device store refuses; the entry page heading counts suggestions the list may not show (needs an `entry_id` filter on `/api/suggestions`) -> docs/reports/review-2026-12-23-fable.md
- OI-60 (2026-12-24) [Natan] try the import with a real Day One and a real Apple Journal export; both readers were built from public descriptions and made-up zips -> docs/how-it-works/06-import.md
- OI-61 (2026-12-24) [agent] after the first real reading, compare its cost with the estimate and correct `apps/api/src/imports/estimate.ts` -> docs/decisions/0010-import-old-journals.md
- OI-62 (2026-12-24) [agent] check that Render's proxy takes a multi-GB upload in one PUT, and that the image has a working `heif-convert` (the Docker build checks it; not built here) -> apps/api/README.md
- OI-63 (2026-12-24) [agent] an imported entry left out of a later request to read (other years chosen) answers only to the monthly budget when "Try again" is pressed on it, not to an import limit -> docs/how-it-works/06-import.md
