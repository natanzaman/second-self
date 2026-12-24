# Status

Last updated: 2026-12-24

Spec, the source of truth: https://claude.ai/artifact/XqjSvairBsDyoNySyMKXYr

## Now
Phases 1 (capture) and 2 (extraction and actions) are built, plus a model per pass, reminder settings, "Remember this", switchable looks, the 2026-12-02 review fixes, nightly encrypted backups (off until the `BACKUP_*` settings are entered in Render) and Tracks pieces 1 to 4, all on main.
Production runs on Render at https://second-self-g6wk.onrender.com and deploys from main once checks pass (since 2026-12-04). Natan's real journal is still the `second_self_development` database on his Mac.
Last recorded checks (Tracks piece 4, on its branch before main): npm test 581 API + 59 app passing, typecheck and build clean. propose@4 passed a live check on Claude Opus 5.5 (2026-12-04). Live models have run end to end (Claude Opus 5.5, gpt-5.5, AssemblyAI, Deepgram, whisper-1, Gemini embeddings); nothing native has run on a simulator or device.
Speed work of 2026-12-24 (first load, job queue, queries, prompt caching on long entries): `docs/progress.md` and F-2026-12-24-1 to 4.
Look back and the features around it (2026-12-24): the year, this day and a random day, echoes, letters to later, chapters, decisions, the wall, the book, search filters, quick jump, Listen back and cues on tracks. None calls a language model. How it works: `docs/how-it-works/05-look-back.md`. Ideas not built, ranked: https://claude.ai/artifact/BxAztCyBW4aZaYBa7bQ4ph
Whole-app Opus review of 2026-12-24: server, pipeline, database, sign-in and backup fixes, `docs/progress.md` "Opus review"; what is left is OI-40 to 44.
Every open check was closed as PASS or WAIVED on 2026-12-03 (table in `docs/archive/HANDOFF.md`, "Check closure").

## In progress
- Import from Day One and Apple Journal (2026-12-24, `docs/how-it-works/06-import.md`, decision 0010): built and tested with made-up exports only; on branch `claude/project-thread-dwj8g7`, waiting for Natan's yes to merge (a merge deploys).
- Motion layer (2026-12-24, `docs/how-it-works/04-motion.md`): springy buttons, rows and the record key, a sliding tab indicator, ticks that pop, screen and look fades; seen in the browser only.
- 2026-12-23 whole-app review (Fable 5.2 and Opus 5.6). The app-side fixes (outbox, capture, Entry, Today, Track, the entry-changes sheet, sign-out, the offline page) are on main; what is left is OI-25 to OI-27. Server findings are with the Opus thread: `docs/reports/review-2026-12-23-fable.md`.

## Next step
Natan picks the next piece (the ranked ideas above).

## Blocked
- Phase 3, 4, 5, calendar sync and a TestFlight build wait on Natan's word.
- Real journal text through Gemini waits on Gemini billing (OI-2).
