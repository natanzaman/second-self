# Handoff: Gemini embeddings and speech-to-text research (cloud chat 1, 2026-11-28)

Written 2026-11-28 12:20Z by the local Mac session "first local run chat 1, 2026-11-28".
Progress log beside it: `progress-local-setup.md` (repo root). Append to it with `cat >>`, never rewrite it.

## Purpose
Second Self is a one-user journaling app; phase 1 (capture) is built and now runs on Natan's Mac.
Two pieces of phase 1 model work, both asked for by Natan on 2026-11-28:
1. "ok we'll use gemini embeddings please." Implement it.
2. "and look into which dedicated service for audio / video-audio into text please." Research only; Natan picks.
He then said: "give me handoff to give to cloud. so we can run it there instread please".
Rule that steers choices (spec, Standing rule): choices are made on technical fit, checked against current docs, not memory.
Full picture: `HANDOFF.md` (root, the port's handoff), the spec https://claude.ai/artifact/XqjSvairBsDyoNySyMKXYr
(Decision log, Open questions), `apps/api/README.md`. Phase 2 is being built by another session on Natan's instruction; do not do phase 2 work here.

## Git state (2026-11-28 12:20Z)
- Repo github.com:natanzaman/second-self, branch `main`, HEAD `d2e9c3b` plus the merge that adds this file. Clean.
- `d2e9c3b` "Start phase 2: schema and shared contract for extraction and actions" was pushed to main by another session at 12:23Z, while this handoff was being written. It adds `apps/api/migrations/003_phase_two.sql`, `packages/shared/src/phase2.ts`, and edits `apps/api/src/db/schema.ts`, `apps/api/src/cli/pipeline-rerun.ts`, `apps/api/test/port.test.ts`, `packages/shared/src/domain.ts`, `packages/shared/src/index.ts`. Natan started it himself in another session. Expect that session to keep pushing to main: fetch and rebase often, and stay out of its files.
- Work in your own branch (name `second-self-gemini-embeddings`), then merge to main. No pull requests.

## Checks already run
- At `158be8d` (same tree as `d160b19`), Node 25.2.1, Postgres 17.12: `npm test` -> "Test Files 9 passed (9) / Tests 119 passed (119)"; `npm run typecheck` exit 0; `npm run build` ok.

## What changed in the local session
- `apps/api/src/config.ts`: Postgres socket folder defaults to /tmp on macOS (commit `158be8d`).
- `.claude/launch.json`, `progress-local-setup.md` added. Merged to main as `d160b19` and pushed.

## Task 1: Gemini embeddings (implement)
Files to read and edit:
- `apps/api/src/ai/types.ts:53-82` `Embeddings`, `Embedder.embed(texts)`: the contract.
- `apps/api/src/ai/index.ts:40-76` `setting`, `defaultFor`, `build`: provider choice. Only `openai` and `claude` exist.
- `apps/api/src/ai/providers/openai.ts:94-102` the existing `embed` (batching, usage, cost): the pattern to follow.
- `apps/api/src/ai/providers/claude.ts`: how a provider is tested against a local stand-in.
- `apps/api/src/ai/prices.ts:11` `cost(model, quantities)`: add the Gemini price.
- `apps/api/src/pipeline/connect.ts:13-52`: embeds moments; re-embeds any moment whose `embedding_model` differs.
- `apps/api/src/domain/search.ts:66-80` `byMeaning`: embeds the query; only compares moments with the same `embedding_model`.
- `apps/api/migrations/001_baseline.sql:142-151`: `moments.embedding vector` has no fixed size, so no migration is needed.
- `apps/api/test/providers.test.ts`, `apps/api/test/support/fake-ai.ts`: where provider tests and fakes live.
- `apps/api/README.md:54-55`: the key and `AI_*` rows to update. New file: `apps/api/src/ai/providers/gemini.ts`.
Decisions made (reverse each by changing the default back in `defaultFor`):
- New provider `gemini`, key in `GEMINI_API_KEY`. When that key is present, `embedding` defaults to Gemini; otherwise OpenAI as now. `AI_EMBEDDING=provider:model` still overrides.
- Documents and queries differ in Gemini (task types). Extend the contract with an optional purpose, for example `embed(texts, { purpose: "document" | "query" })`; connect passes document, search passes query, OpenAI ignores it.
- Store 1536-dimension vectors (Gemini's output dimension setting), normalised if the docs say smaller sizes are not.
- The name written to `embedding_model` must change when the size changes (for example `<model>@1536`), because connect and search use that name to decide what is comparable.
- Call the REST API with `fetch` unless the current docs give a reason to add Google's SDK.
- Journal text never goes to the logs, including in error messages from this provider.
Done when: provider and tests in place (stand-in server, as for Claude; regression tests first), full suite and typecheck pass, README updated, one live call made if a `GEMINI_API_KEY` exists in the environment (say plainly if none does), merged to main and pushed.

## Task 2: speech-to-text research (no code)
Write `docs/research/report-speech-to-text.md`: summary and recommendation first (one first choice, one runner-up to benchmark), one comparison table, notes per service, "Not verified", "Sources" (every URL opened, dated).
Requirements, in order of weight:
1. A start and end time for every word.
2. A confidence value per word. The current `whisper-1` gives word times but confidence only per segment (`apps/api/src/ai/providers/openai.ts:31-57`); that gap is why this research exists.
3. Long files (10 seconds to 90+ minutes) without the app chunking: limits, sync vs async, upload vs URL (the bucket is private; presigned links are possible).
4. Accuracy on noisy, casual, single-speaker English recorded while walking. Say which benchmarks are vendor-run.
5. Punctuation and paragraph breaks (unpunctuated output has been a problem).
6. Privacy: retention, training on customer data, opt-out, zero-retention, processing region.
7. Price per audio hour. 8. Other languages and mid-recording language switches (report only). 9. Ease from Node 22.
Not needed: diarisation. Note separately whether low-latency streaming exists (phase 5 wants live conversation).
Candidates at minimum: Deepgram, AssemblyAI, ElevenLabs Scribe, Google Cloud Speech-to-Text (Chirp), Speechmatics, Gladia, Mistral Voxtral, Groq-hosted Whisper; baselines OpenAI `whisper-1`, OpenAI's newer transcription models, Gemini as a transcriber.
Open each vendor's current docs and pricing page; a search snippet is not a source. No sign-ups, no keys.

## How Natan wants the work done (his global rules do not load in the cloud)
- Implement on Opus (medium effort for this glue). Then an Opus high review in a fresh context, given only the brief and the diff; fix findings with a regression test first.
- Run `npm test` and `npm run typecheck` yourself before saying done or committing.
- Commit only your own files with explicit `git add <paths>`, never `git add -A`. Never rewrite history.
- Before merging: `git fetch`, rebase the branch on `origin/main`, rerun checks if anything came in, `git merge --no-ff` into main.
- Every push: `git push --force-with-lease --force-if-includes`. Pushes to main must be fast-forwards.
- Ask before any paid run beyond a few cents and before anything dangerous. Commits, merges and pushes need no ask; record each (hash, branch, what) in the progress log.
- Decisions for Natan go as plain numbered questions, recommended option first with one line of why.
- Stop and report at the end of each piece: what changed, what is tested, what is not.

## Commands
```sh
npm install
npm test            # creates and migrates second_self_api_test; needs Postgres 16+ with pgvector
npm run typecheck
npm run build
```
On the Mac only: Postgres 17 runs on port 5433, so prefix with `PGPORT=5433` (see `progress-local-setup.md`).

## Decisions needed from Natan
1. Record "Gemini embeddings" in the spec's Decision log. Recommended: yes, one row; the spec is the source of truth and the cloud session may not be able to edit it.
2. Speech service: after the report, pick one to add and benchmark against `whisper-1`.
3. Does he journal in more than one language? Unanswered; it affects the speech choice.
4. Resolved. Phase 2 on main (`d2e9c3b`) is Natan's own instruction (asked "Did you start the phase 2 work that another session pushed to main?", he answered "Yes, that's mine", 2026-11-28). Phase 2 belongs to that other session; this handoff's work does not include it.

## Subagents and sessions started by the local session
- Review of the socket fix (code-reviewer, Opus high, 37k tokens): no serious findings, done.
- Speech research (Sonnet) and Gemini docs fetch (Haiku): both stopped before reporting when the work moved to the cloud. Nothing of theirs was kept.

## Not verified
- The current Gemini embedding model id, sizes, task type names, limits, price and data-use terms: all from memory (`gemini-embedding-001`, 3072 default, about $0.15 per million tokens). Check the docs first. The docs pages at ai.google.dev may now redirect to aistudio.google.com.
- Whether Gemini's free tier uses content to improve Google products; if so, journal text needs a paid-tier key.
- Whether any `GEMINI_API_KEY` exists. No live Gemini call has been made.
- Whether `npm test` passes on the merge commit itself (same tree as the tested commit).
- What the app does when a model job is set to `none`.

## Next chat
Scope: tasks 1 and 2 above, in either order or in parallel (they touch different files). Read first: this file, `progress-local-setup.md`, `HANDOFF.md`.
Report recipient: none reachable from the cloud. Put the result in `progress-local-setup.md` (pushed to main) and in your final message.
