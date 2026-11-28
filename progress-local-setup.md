# Progress: first local run on the Mac (chat 1, 2026-11-28)

Works from HANDOFF.md ("First run on the Mac"). Branch claude/handoff-spec-review-43d7cf at cdbd344.

## Postgres (2026-11-28 11:35Z)
- The server on 5432 is Postgres 14.20 with no pgvector; left untouched.
- Started the installed postgresql@17 (17.12, pgvector 0.8.6) on port 5433, no config file edited:
  `LC_ALL=en_US.UTF-8 /opt/homebrew/opt/postgresql@17/bin/pg_ctl -D /opt/homebrew/var/postgresql@17 -o "-p 5433" -l /opt/homebrew/var/log/postgresql@17-5433.log -w start`
  Without LC_ALL it dies with "postmaster became multithreaded during startup".
- Not persistent: after a reboot run the same command again. Stop: same command with `stop`.
- The app needs `PGHOST=/tmp PGPORT=5433` in the shell (config.ts defaults the socket dir to /var/run/postgresql).

## Install, checks (2026-11-28 11:40Z, at cdbd344, Node 25.2.1, Postgres 17.12 on 5433)
- `createdb -p 5433 second_self_development`; `npm install` (829 packages; EBADENGINE warnings: React Native 0.88 packages want Node ^22.13, ^24.3 or >=26, Node here is 25.2.1).
- npm 11 rewrote "peer" flags in package-lock.json; reverted with `git checkout -- package-lock.json`.
- `PGHOST=/tmp PGPORT=5433 npm test`: "Test Files 9 passed (9) / Tests 118 passed (118)".
- `npm run typecheck`: clean in api, app, shared.
- `npm run build`: web app and API both build.
- Added .claude/launch.json (dev server config for the app's browser pane: API dev on :3000 with the two PG variables).

## Server boot (2026-11-28 11:43Z)
- Dev server started from .claude/launch.json (`env PGHOST=/tmp PGPORT=5433 npm run dev --workspace @second-self/api`); listens on :3000, migrated the development database on boot.
- http://localhost:3000 shows the first-run page ("This journal has no owner yet"). No account created: that is Natan's step (email, password, authenticator).

## State now
- Decision taken: Postgres 17 on port 5433 beside the 14 server. Reverse: stop it with pg_ctl (command above) and `dropdb -p 5433 second_self_development second_self_api_test`.
- Not verified: API keys present in the shell (a hook blocks the check), any pipeline pass with real models, Node 22 (ran on 25.2.1), anything on the iPhone.
- Found: on macOS the API's default socket dir (/var/run/postgresql, apps/api/src/config.ts:65) is wrong for Homebrew Postgres, so HANDOFF.md's first-run block fails without PGHOST=/tmp. Not fixed.
- Next: Natan creates the account and journals one entry of each kind (HANDOFF "Suggested order" step 1).

## Socket default fix (2026-11-28 11:58Z)
- apps/api/src/config.ts `localDatabaseUrl`: socket folder defaults to /tmp on macOS, /var/run/postgresql elsewhere; PGHOST still overrides. README row for DATABASE_URL updated. HANDOFF.md's first-run block now needs only PGPORT=5433 on this Mac (because Postgres 17 is on 5433).
- Regression test added in apps/api/test/port.test.ts; seen failing before the fix. `PGPORT=5433 npm test` with PGHOST unset: 119 passed (119). Typecheck clean.
- Review (code-reviewer, Opus high, fresh context): no serious findings; 2 minor. Applied #1 (assert loadConfig follows process.platform). Not applied, open question: `postgres:///name?sslmode=...` (a query string) skips the socket expansion (pre-existing, config.ts regex).
- Reverse: `git revert` the commit below.

## Merge and move to the cloud (2026-11-28 12:20Z)
- Merged claude/handoff-spec-review-43d7cf into main as d160b19 (--no-ff) and pushed; main = origin/main.
- Account created by Natan on the Mac at http://localhost:3000 (his word; not checked in the database).
- Natan, 2026-11-28: "ok we'll use gemini embeddings please. and look into which dedicated service for audio / video-audio into text please." Then: "give me handoff to give to cloud. so we can run it there instread please".
- No Gemini code written here. Two helper agents started for this (speech research, Gemini docs fetch) were stopped before reporting.
- Cloud handoff: docs/handoff-gemini-embeddings-speech-research.md.
- State: local chat done once this is pushed. Next: the cloud session does tasks 1 and 2 of that handoff. Waiting on: Natan's answers to its three decisions.

## Phase 2 on main is Natan's (2026-11-28 12:45Z)
- d2e9c3b "Start phase 2: schema and shared contract for extraction and actions" was pushed to main by another session during the merge. Natan: "Yes, that's mine". Rebased onto it; `PGPORT=5433 npm test` on the rebased branch: 119 passed (119); typecheck exit 0.
- Cloud handoff merged to main as 4a34267 and pushed; handoff text updated to say phase 2 is his.
- State: local chat done. Dev server (:3000) and Postgres 17 (:5433) still running on the Mac.

## Cloud chat 1: Gemini embeddings and speech-to-text research (2026-11-28 13:00Z)
Works from docs/handoff-gemini-embeddings-speech-research.md. Cloud session (the one that built phase 1 and the port).

### Task 1: Gemini embeddings (done, on main)
- New provider apps/api/src/ai/providers/gemini.ts (REST with fetch, key in the x-goog-api-key header). Embedding defaults to Gemini when GEMINI_API_KEY is set, else OpenAI as before; AI_EMBEDDING still overrides.
- Default model is gemini-embedding-2, NOT the handoff's remembered gemini-embedding-001. From Google's current pages (opened 2026-11-28; ai.google.dev now redirects to aistudio.google.com): 2 is stable, takes 8,192 tokens per text (001: 2,048), returns reduced sizes already normalised (001 does not), reports token usage (001 reports none), costs $0.20 per million tokens (001: $0.15). Reverse: AI_EMBEDDING=gemini:gemini-embedding-001, or change defaultFor in apps/api/src/ai/index.ts.
- Stored name carries the size (gemini-embedding-2@1536). embed(texts, { purpose }) added: connect sends "document", search sends "query"; OpenAI ignores it. For model 2 the purpose is a text prefix (the docs say it takes no taskType); for 001 it is taskType.
- Found live, not in the docs: 001 ignores embedContentConfig and honours only the deprecated top-level fields; 001 returns no usage, so its runs record no cost; at most 100 texts per batch request.
- Review (Opus high, fresh context, brief and diff only): nothing serious. Fixed test-first: (1) the search cut-off (0.75, tuned for OpenAI) filtered nothing for Gemini, so each embedder now carries its own maximum distance; (2) the batching test did not really assert order across batches; (3) an all-zero or non-numeric vector is an error, HTTP 408 and a connection dropped mid-body are retried; (4) README names the re-embed command.
- Cut-off calibration (live, 20 made-up moments, 10 queries, cosine distance): gemini-embedding-2@1536 matching 0.209 to 0.298, non-matching 0.339 to 0.498, cut-off 0.32. gemini-embedding-001@1536 matching 0.271 to 0.346, non-matching 0.384 to 0.528, cut-off 0.37. text-embedding-3-small matching 0.401 to 0.640, non-matching 0.702 to 1.031, left at 0.75 (about 0.68 would separate this sample). Small sample: the Gemini gap is narrow, so some loose real matches may fall just outside.
- Live check with the key in the cloud environment: 1,536-value unit-length vectors; a related query ranked its document first (0.769 against 0.57 or less); one typed entry through the real pipeline stored embedding_model "gemini-embedding-2@1536" and was found by a query sharing no words; the server log held neither the text nor the key. Total spend under one cent.
- Checks run by the cloud session itself on the rebased branch (Node 22.23.5, Postgres 16.15): npm run typecheck exit 0; npm test "Test Files 14 passed (14) / Tests 189 passed (189)" (179 on main plus 10 new).
- After changing embedding model or size, older vectors stay but search by meaning ignores them until: npm run pipeline:rerun -- --passes connect (it queues the work; the server or worker does it). On the Mac this applies as soon as GEMINI_API_KEY is in the shell.

### Task 2: speech-to-text research (done, on main)
- Report: docs/research/report-speech-to-text.md. No code, no accounts, no API calls. Every fact from vendor pages opened 2026-11-28; the report lists what could not be opened or verified.
- Urgent and independent of the choice: OpenAI's docs mark whisper-1 (and gpt-4o-transcribe) deprecated, shutting down 2027-02-26; the replacement gpt-transcribe has no documented word timestamps.
- First choice AssemblyAI assemblyai-stt-3-7: word start, end and 0-to-1 confidence; one file up to 10 h and 5 GB by URL; 2.51% word error rate on the Artificial Analysis index; $0.21 per audio hour. Runner-up to benchmark Deepgram nova-3: the only docs that define word confidence as a calibrated probability; mip_opt_out=true per request gives zero retention; 5.18% on the same index; $0.258 per hour.
- Before sending real journal audio: AssemblyAI lets only paid accounts opt out of training; Deepgram trains on requests unless mip_opt_out=true is sent.

### Commits, merges, pushes (all by the cloud session)
- a6aa52f branch second-self-speech-research: the report. Merged to main as 4c1ef9f (--no-ff), pushed.
- a234233 and 5cfc9a7 branch second-self-gemini-embeddings (rebased on main; were f321a53 and eb07064): provider, then review fixes. Merged to main as d7feab1 (--no-ff), pushed.
- Also on main from this session, phase 2 (Natan: "ok go for phase 2 pls", then "and please start phase 2"): d2e9c3b schema and contract; ec04d2b merge of phase2/actions (inbox, people, tasks, schedule, reminders, today). Still running on their own branches: phase2/pipeline (extract, resolve, connect, propose) and phase2/app (screens).
- Pushes to main were plain "git push origin main" (fast-forward only). The cloud session's safety check refused --force-with-lease on main; a plain push cannot rewrite history either.

### Not verified
- Which tier the cloud GEMINI_API_KEY is on. Google's terms: free-tier content is used to improve its products and may be read by reviewers ("Do not submit sensitive, confidential, or personal information to the Unpaid Services"); paid tier is not used that way. Journal text needs a key from a project with billing on.
- The Gemini cut-offs on real journal text (calibrated on 20 made-up sentences).
- A timeout in the middle of a response body (same code path as the tested dropped connection); the pipeline:rerun command live.
- Nothing in the speech report was run against any API; no source measures noisy walking audio.
- Older problems the review noted, not introduced here and not fixed: one very long unpunctuated moment can exceed an embedding model's input limit; an embedding outage that outlasts every retry could mark an entry failed (the phase 2 pipeline branch changes this path).

### Cloud environment note
- Vendor docs hosts were blocked. With Natan's approval at each prompt, the cloud session moved to a new personal environment named "second-self" that allows them. It has no saved variables: after a restart the API keys must be added in that environment's settings.

### Decisions for Natan
1. Speech service to add and benchmark against whisper-1. Recommended: AssemblyAI first, Deepgram as the comparison; whisper-1 ends 2027-02-26 either way.
2. Gemini model. Recommended: keep gemini-embedding-2 (longer texts, usage reported); the handoff named 001 from memory.
3. Confirm the Gemini key is on a paid project before journaling real entries with it. Recommended: check in Google AI Studio; if free tier, switch the key or set AI_EMBEDDING=openai:text-embedding-3-small.
4. Record "Gemini embeddings" in the spec's Decision log. Recommended: yes, one row; not done from the cloud.
5. Does he journal in more than one language? Still unanswered; AssemblyAI's main model covers 32 languages.
