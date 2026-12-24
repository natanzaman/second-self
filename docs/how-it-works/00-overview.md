# Overview

Last verified: 2026-12-24

## What the system is
Second Self is a private journal for one owner. Entries go in as text, voice, a photo of a handwritten page, or video, from the iPhone app or the web app. Each entry is kept exactly as made, turned into text in the background, and split into moments; later passes read out people, places, projects and interests, plans and things done, and propose tasks, schedule items, reminders, goals and tracks that become real only when the owner accepts them. The spec (https://claude.ai/artifact/XqjSvairBsDyoNySyMKXYr) is the source of truth; for people, see `README.md`.

What exists, by phase:
- Phase 1, capture: text, voice, a photographed page and film go in; each is kept as made, turned into text and split into moments. Timeline, entry screen, corrections, search by words and by meaning, export, offline capture.
- Phase 2, extraction and actions: people, places, projects and interests; plans, promises and things done; an inbox of suggestions (accept, edit, dismiss, undo); tasks, a schedule, reminders with nudges, Today, People.
- Added since: a language model per pass; reminder settings in the app; "Remember this" (core memories made by hand, with levels and evidence); Gemini embeddings; AssemblyAI and Deepgram speech with per-word flags and paragraphs (normalize@2); dates on back-dated pages and "before" deadlines (extract@2, propose@2); changing an entry's date re-reads it; switchable looks; session control, throttling and a monthly AI spend cap; nightly encrypted backups; Tracks (habits, things to stop, goals) with inbox offers (extract@3, propose@3).
- Not started, and not to be started until Natan says so: phase 3 (the memory core building core memories itself, the nightly and weekly passes, topic map and trends), phase 4 (the assistant), phase 5 (the second self), calendar sync, a TestFlight build.

## Map by module
- `apps/api`: Node 22, Fastify 5, Kysely over `pg`, pg-boss jobs, ffmpeg, vitest. Every setting, route and production detail: `apps/api/README.md`.
- `apps/app`: one Expo codebase for the iPhone app and the web app. Phone and browser differences are paired `*.native.ts(x)` / `*.web.ts(x)` files. Details: `apps/app/README.md`, `apps/app/AGENTS.md`.
- `packages/shared`: zod schemas and types for every record and route. Change the contract here first, then both sides. Neither app redefines a type.
- `apps/api/migrations`: numbered SQL, applied in order.
- `apps/api/rulebooks/<pass>/vN.yml`: versioned instructions per pipeline pass.
- `apps/app/e2e`: browser checks, test media, and `run.sh` to run one.
- `Dockerfile`, `docker/`, `render.yaml`: the production image and the Render Blueprint (one Docker web service, Render Postgres 17, a 10 GB disk).
- `.github/workflows/checks.yml`: CI; a passing run on main triggers the Render deploy.

## Where things run
- Cloud: the `second-self` environment. Its setup script installs pgvector, starts Postgres and runs `npm install`. Keys: OpenAI, Gemini, AssemblyAI and Deepgram are network secrets; the Claude key and workspace id are variables (see "Gotchas" in `AGENTS.md`).
- Mac: `~/second-self`, Postgres 17 with pgvector on port 5433 (`PGHOST=/tmp PGPORT=5433`), Node 25; keys exported under their `SECOND_SELF_` names (see `03-models-and-keys.md`). The real journal is the `second_self_development` database there.
- Production: Render, https://second-self-g6wk.onrender.com, deployed from main once checks pass ("Production on Render" in `apps/api/README.md`).

## Invariants
The full list is "Rules the build holds to" in `AGENTS.md`. In short: raw files and original transcripts are never changed; an upload is confirmed when the file lands and processing never loses an entry; nothing becomes a task, schedule item, reminder or core memory without the owner; every pass records input, output, model, cost and rule version; a used rulebook version never changes.

## Feature and process files
- `01-capture-pipeline.md`: from upload to moments, the job chain and its retries.
- `02-extraction-and-inbox.md`: extract, resolve, connect, propose, and what accepting a suggestion makes.
- `03-models-and-keys.md`: which AI model does what, the settings that choose them, and the key names.
- `05-look-back.md`: meeting old entries again, and what the owner keeps by hand (letters, chapters, decisions).
- `06-import.md`: bringing in a Day One or Apple Journal export, free, and reading it with AI under a limit.
