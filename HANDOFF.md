# Where Second Self stands

Last rewritten 2026-11-29. This file is the current state: what exists, what
has been verified, what waits on Natan. The history of how it got here is in
`progress-local-setup.md`. Working rules and commands are in `CLAUDE.md`.

Spec, the source of truth: https://claude.ai/artifact/XqjSvairBsDyoNySyMKXYr

## What exists

- **Phase 1, capture.** Text, voice, a photographed page and film go in; each
  is kept as made, turned into text and split into moments. Timeline, entry
  screen, corrections, search by words and by meaning, export, offline capture.
- **Phase 2, extraction and actions.** People, places, projects and interests;
  plans, promises and things done; an inbox of suggestions (accept, edit,
  dismiss, undo); tasks, a schedule, reminders with nudges, Today, People.
- **Added since:** a language model per pass; reminder settings in the app;
  "Remember this" (core memories made by hand, with levels and evidence);
  Gemini embeddings; AssemblyAI and Deepgram speech with per-word flags and
  paragraphs (normalize@2); dates on back-dated pages and "before" deadlines
  (extract@2, propose@2); changing an entry's date re-reads it.
- **Not started, and not to be started until Natan says so:** phase 3 (the
  memory core building core memories itself, the nightly and weekly passes,
  topic map and trends), phase 4 (the assistant), phase 5 (the second self),
  calendar sync, hosting, a TestFlight build.
- **Deployed on Render** (2026-12-01) at https://second-self-g6wk.onrender.com:
  one Docker web service, Render Postgres 17, a 10 GB disk; deploys follow main once its checks pass (since 2026-12-04)
  (see "Production on Render" in apps/api/README.md). Natan's existing journal is
  still the `second_self_development` database on his Mac.
- **Review fixes waiting on Natan** (2026-12-03, branch
  `claude/project-thread-yccdn6`, not yet on main or Render): the sign-in
  bypass (`/%61pi/...`), session control (sign out other devices, change
  password, new recovery codes), sign-in throttling, a monthly AI spend cap
  (`AI_MONTHLY_LIMIT_USD`, default 25), pipeline runs that no longer overlap,
  upload clean-up, streamed export, date checks, a safer phone outbox, and CI
  in `.github/workflows/checks.yml`. New production setting:
  `TRUSTED_PROXY_HOPS` (default 3, not checked against Render). Review doc:
  https://claude.ai/artifact/MyLkNi9cuT9UgWyP5ixTL1

- **Nightly encrypted backups** (2026-12-03): database dump and every stored
  file, encrypted with an age public key the owner holds, to an S3-compatible
  bucket (Cloudflare R2 planned); restore script with file checks. Off until
  the `BACKUP_*` settings are entered in Render. Setup and restore: "Backups" in
  apps/api/README.md. Not yet run against R2, Render Postgres or the real image.

## Verified

- Backend: 456 API tests and 19 app tests (`npm test` runs both), typecheck
  and build clean (2026-12-03, on the review branch).
- Web build in Chromium against the built server (`apps/app/e2e`): first run,
  every capture kind, timeline, corrections, search, export, offline, the
  installed app, phase 2 screens and journey, core memories, settings.
- The iPhone app's exact requests, made from Node: 16 of 16.
- Live models, each at least once:
  - Claude Opus 5.5: the full phase 2 journey (splitting, extraction,
    summaries, marking plans done), a handwritten page read exactly, and the
    plan-dates check (`apps/app/e2e/plan-dates-live.cjs`).
  - gpt-5.5 and gpt-5.4-mini: the phase 2 journey.
  - AssemblyAI, Deepgram and whisper-1: the same 17-second clip, identical
    words; AssemblyAI's clean-up confirmed on its side.
  - Gemini embeddings: search by meaning.

## Not verified

- **Anything native.** No simulator or device run yet: recording with the
  phone locked or killed, the camera, the Keychain session, notifications,
  VoiceOver. Brief: `docs/handoff-ios-simulator-check.md`.
- **Real input.** The spoken clip is a synthetic voice and the handwritten page
  was generated neat print. No real voice (English or Hebrew), no long or
  noisy recording, no real hand, no photo from a phone camera.
- **Speech through the whole app on AssemblyAI or Deepgram.** Only the compare
  command has called them. Unknown: Deepgram on a 90-minute file, whether
  AssemblyAI accepts a delete while a transcript is still processing.
- **Push delivery** to a browser or an iPhone (tested against stand-ins only).
- **The S3 storage driver** against a real bucket.
- The cloud environment's setup script on a fresh container.
- **From the 2026-12-03 review fixes:** the CI workflow has never run on
  GitHub; `TRUSTED_PROXY_HOPS=3` against Render's real proxy chain; pg-boss
  heartbeats on Render; the phone outbox's file handling on a device; the
  export's snapshot holding under a cancelled download; the settings screens
  other than account security in a browser.

## Waiting on Natan

1. **Gemini billing.** The key is on the free tier, where Google may use what
   is sent. Enable billing on its project before real entries, or set
   `AI_EMBEDDING=openai:text-embedding-3-small`.
2. **Real entries.** A few voice entries and a handwritten page of his own, to
   compare the speech services and test handwriting for real.
3. **The simulator run** on his Mac, then a development build on his iPhone.
4. **Deepgram's dashboard:** confirm Usage, Logs shows the opt-out as on.
5. **TestFlight.** Hosting is settled: Render, live at
   https://second-self-g6wk.onrender.com (set in `apps/app/eas.json`). The build
   needs his Expo and Apple accounts. Bundle id `com.natanzaman.secondself`.
6. **The word to start phase 3.**

## Where things run

- **Cloud:** the `second-self` environment. Its setup script installs
  pgvector, starts Postgres and runs `npm install`. Keys: OpenAI, Gemini,
  AssemblyAI and Deepgram are network secrets; the Claude key and workspace id
  are variables. See "Things that bite" in `CLAUDE.md`.
- **Mac:** `~/second-self`, Postgres 17 with pgvector on port 5433
  (`PGHOST=/tmp PGPORT=5433`), Node 25. Export the keys under their
  `SECOND_SELF_` names (`SECOND_SELF_ANTHROPIC_API_KEY` for Claude,
  `SECOND_SELF_OPENAI_API_KEY`, `SECOND_SELF_GEMINI_API_KEY`,
  `SECOND_SELF_ASSEMBLYAI_API_KEY`, `SECOND_SELF_DEEPGRAM_API_KEY`); the generic
  names are only a fallback.

## Known gaps

- A voice recording killed mid-way on the iPhone may be unreadable (`.m4a` is
  completed only on stop); `apps/app/src/lib/recorder.native.ts` documents the
  switch to WAV. A film killed mid-recording is not recoverable.
- Sharing a file into the iPhone app is not built (import covers it).
- Search stems words as English.
- A file shared into the web app is filed under today, not its own date.
- An AssemblyAI upload whose submit fails, or whose answer is lost, cannot be
  deleted by the app; the account's retention time (1 day) removes it.
- Changing an entry's date while it is still processing is untested.

## Check closure (2026-12-03)

| Check (file:line) | State | Evidence or reason |
|---|---|---|
| HANDOFF.md:65 anything native (simulator or device: locked-phone recording, camera, Keychain, notifications, VoiceOver) | WAIVED (Natan 2026-12-03, not validated in real life) | No simulator or device run; docs/handoff-ios-simulator-check.md brief not run |
| HANDOFF.md:68 real input (real voice English/Hebrew, long or noisy recording, real handwriting, phone-camera photo) | WAIVED (Natan 2026-12-03, not validated in real life) | Only synthetic clip and generated print tested |
| HANDOFF.md:71 speech through the whole app on AssemblyAI or Deepgram (Deepgram 90-minute file, AssemblyAI delete while processing) | WAIVED (Natan 2026-12-03, not validated in real life) | Only compare command called the vendors |
| HANDOFF.md:74 push delivery to a browser or iPhone | WAIVED (Natan 2026-12-03, not validated in real life) | Only stand-ins tested |
| HANDOFF.md:75 S3 storage driver against a real bucket (and backups note HANDOFF.md:40-44: R2, Render Postgres, real image) | WAIVED (Natan 2026-12-03, not validated in real life) | No real bucket, R2 or image run |
| HANDOFF.md:76 cloud environment setup script on a fresh container | WAIVED (Natan 2026-12-03, not validated in real life) | Fresh-container setup run not performed |
| HANDOFF.md:77 2026-12-03 review fixes (CI on GitHub, TRUSTED_PROXY_HOPS=3 on Render, pg-boss heartbeats, outbox on device, export under cancelled download, settings screens) | WAIVED (Natan 2026-12-03, not validated in real life) | None of these run live |
| HANDOFF.md:83-92 Waiting on Natan 1 Gemini billing | WAIVED (Natan 2026-12-03, not validated in real life) | Billing change not confirmed; decision for Natan |
| HANDOFF.md:83-92 Waiting on Natan 2 real entries | WAIVED (Natan 2026-12-03, not validated in real life) | Real voice and handwriting entries not run |
| HANDOFF.md:83-92 Waiting on Natan 3 simulator run, dev build on iPhone | WAIVED (Natan 2026-12-03, not validated in real life) | Simulator and iPhone runs not done |
| HANDOFF.md:83-92 Waiting on Natan 4 Deepgram dashboard opt-out | WAIVED (Natan 2026-12-03, not validated in real life) | Dashboard Usage, Logs not checked |
| HANDOFF.md:83-92 Waiting on Natan 5 TestFlight | WAIVED (Natan 2026-12-03, not validated in real life) | Build and Apple account step not done |
| HANDOFF.md:83-92 Waiting on Natan 6 word to start phase 3 | NOT A CHECK: decision tracked in HANDOFF.md:83-92 | Natan's go-ahead, not a test |
