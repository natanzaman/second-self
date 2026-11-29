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

## Cloud chat 1: phase 2 built and merged (2026-11-28 13:20Z)
Asked for by Natan in the cloud session ("ok go for phase 2 pls", then "and please start phase 2"). Three parallel agents, each in its own worktree and branch, merged straight into main.

### What is on main
- Pipeline (branch phase2/pipeline): extract, resolve, connect (now links, counts and summary sheets as well as embeddings, rulebook connect@2) and propose; one retryable job per pass; a failure in any of these never fails the entry. Dates like "tomorrow morning" are worked out in code in the owner's time zone. An evening entry marks a matching task or plan item done only when the match is certain and unique, with undo.
- Actions (branch phase2/actions): the inbox (accept, accept with changes, accept a whole plan, dismiss, answer, reopen), people and interest sheets with edit and merge, tasks, schedule, reminders, GET /api/today, PATCH /api/account for the time zone. A reminder job runs every minute: notify at the due time, again at +60 and +120 minutes, then it becomes a check-in in the inbox. Migration 004 adds suggestions.core_memory_id.
- App (branch phase2/app): Today, Inbox, People, the entry additions, five phone tabs (Capture, Today, Timeline, People, Search), notification switches. On iPhone the app also schedules each reminder as a local notification while the server has no Apple key.
- Wrap-up by the cloud session: DELETE /api/devices so switching notifications off also stops the server sending to that device; root README brought up to phase 2.

### Checks run by the cloud session on merged main (Node 22.23.5, Postgres 16.15)
- npm run typecheck exit 0; npm test "Test Files 16 passed (16) / Tests 236 passed (236)"; npm run build ok.
- Browser runs against the built server, all passing: apps/app/e2e/phase2-journey.cjs (real models, first run), phase2-screens.cjs (seeded rows, 46 checks), journey.cjs, installed.cjs, phone-contract.cjs (16 of 16). Search by meaning in journey.cjs ran on gemini-embedding-2@1536.
- These browser runs used AI_LLM=openai:gpt-5.4-mini to keep the spend to a few cents. The pipeline agent's own live run used gpt-5.5: 4 typed entries, about $0.33 in total, roughly $0.08 per entry, 16 to 36 seconds each. That run was started before the cloud session had read the "ask before paid runs beyond a few cents" rule.

### What the models got right and wrong (pipeline agent's live run, gpt-5.5)
- Right: "my sister" and "Dana, my sister" became one person; a morning plan became schedule items for the day; "dentist by Friday" a task due Friday; "call my sister at 6" a reminder at 18:00 local; a wish mentioned in three entries became a goal; the evening match marked two things done and left an uncertain one alone.
- Still wrong sometimes: wordy aliases for interests, trivial events extracted, one self-description split in two. With gpt-5.4-mini in the browser run: "I'll call my sister Dana at seven tonight" came out as a schedule item, not a reminder, and Aviv gained the alias "lunch with Aviv".

### Not verified
- Anything on a real phone: local reminder notifications, the five tabs, pickers, time zone reading.
- Delivery of a reminder to a real browser or iPhone. Web push and APNs are tested against local stand-ins only; the server needs VAPID keys and an Apple push key (apps/api/README.md).
- The Claude adapter on the new passes (no Anthropic key in the cloud).
- The "unclear match" question raised by real models (covered with fakes only); goals beyond one three-entry case.
- The gpt-5.5 price in apps/api/config/ai_prices.yml ($5 in, $30 out per million tokens) comes from third-party listings, not OpenAI's own page.
- Calendar sync is not built (it is outside phase 2's row in the spec and needs Natan's accounts).

### Commits and merges on main (all pushed)
- d2e9c3b schema and contract; ec04d2b merge of phase2/actions; 2ca02b4 merge of phase2/app; 66b2fdd merge of phase2/pipeline; then the wrap-up merge that carries this entry.

### Decisions for Natan
1. Which model reads entries. Recommended: keep gpt-5.5 (or Claude once a key exists) for extraction; the cheaper mini model made visibly worse calls on two of three entries. One AI_LLM setting serves every pass today, so a cheaper model for one pass needs a small change.
2. Reminder nudging: 60 minutes apart, three notifications, then a check-in. Recommended: keep; both are settings (REMINDER_NUDGE_MINUTES, REMINDER_MAX_NUDGES).
3. Accepting a goal writes a core_memories row now, ahead of phase 3. Recommended: keep; it is what the spec says a goal becomes.
4. Existing entries on the Mac get the new passes with: npm run pipeline:rerun -- --passes extract,resolve,connect,propose (costs about $0.08 per entry on gpt-5.5).

## Cloud chat 1: Natan's answers on phase 2, built and merged (2026-11-29 03:00Z)
Natan's answers to the phase 2 decisions: (1) "which is best to impl? changing doesnt matter"; (2) nudging "keep & configurable"; (3) goals should become core memories, and "even things that arent or wouldnt be considered goals should also be able to be core memoried and points to remember"; (4) no existing entries. Then: "i think we'll just use claude please. unless openai has an edge in certain areas".

### What is on main
- A language model per pass (branch second-self-model-and-reminder-settings): AI_LLM stays the default for every pass; AI_LLM_SEGMENT, AI_LLM_EXTRACT, AI_LLM_RESOLVE, AI_LLM_SUMMARY and AI_LLM_PROPOSE override one pass each (provider:model, or none). Settings shows any pass that differs.
- Reminder nudging set in the app (same branch): a Reminders section in Settings, "Nudge again after" (5 minutes to 24 hours) and "Stop after" (1 to 10 notifications), saved per owner; the two REMINDER_* variables remain the server defaults. Migration 005. A reminder already waiting keeps its next nudge time; the settings in effect when it comes decide what happens. An out-of-range REMINDER_* value now stops the server at startup with a clear error.
- The app's own Claude key (same branch): the backend reads SECOND_SELF_ANTHROPIC_API_KEY first, then ANTHROPIC_API_KEY. The Claude client now takes nothing from the surrounding shell: it sends only to https://api.anthropic.com (or SECOND_SELF_ANTHROPIC_BASE_URL), ignores ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_CUSTOM_HEADERS and ANTHROPIC_LOG, and refuses to start a Claude call without its own key. On the Mac, export SECOND_SELF_ANTHROPIC_API_KEY, not ANTHROPIC_API_KEY, so it cannot collide with Claude Code.
- "Remember this" (branch second-self-remember-this): any moment, and any plan, thing done or self-description found in one, can be made a core memory by hand: the owner writes the sentence and the passage is its evidence. A Core memories list and a page per memory (passages that open the entry, level Defining / Active / Background in one tap with every change in level_changes, notes, archive, add or remove a passage; the last supporting passage cannot be removed). Accepted goals appear in the same list. Routes under /api/memories; contract in packages/shared/src/memories.ts. Nothing automatic: the memory core of phase 3 is not started.

### How it was done
- Two implementation agents on Opus (medium), each in its own worktree and branch, tests first. Each diff then reviewed on Opus (high) in a fresh context with only a written brief and the diff. Neither review found anything serious; every finding was fixed with a regression test first. Notable ones: the Claude client could pick up a gateway address or debug logging from the shell; two tests failed when SECOND_SELF_ANTHROPIC_API_KEY was set; re-accepting a goal overwrote the owner's wording; a memory could be left with only an opposing passage; a double tap made two memories.

### Checks run by the cloud session on merged main (Node 22.23.5, Postgres 16.15)
- npm run typecheck exit 0; npm test "Test Files 19 passed (19) / Tests 287 passed (287)", and the same 287 with SECOND_SELF_ANTHROPIC_API_KEY set in the shell; npm run build ok.
- Browser runs against the built server, all passing: core-memories.cjs (49 checks), settings.cjs (33), phase2-screens.cjs (46, after fixing a timing flaw in the test itself), phase2-journey.cjs and journey.cjs with real models (gpt-5.4-mini for language to keep spend to a few cents, whisper-1, gemini-embedding-2@1536).

### Keys in the cloud environment "second-self"
- OpenAI and Gemini keys are saved as network secrets: the session proxy adds them to requests, so no variable holds them. To run the server there: NODE_USE_ENV_PROXY=1 OPENAI_API_KEY=proxy-injected GEMINI_API_KEY=proxy-injected (placeholders; Node's fetch ignores the proxy without the first one).
- The Claude key is saved as the variable SECOND_SELF_ANTHROPIC_API_KEY (the name ANTHROPIC_API_KEY is reserved there). It reaches a machine only after a restart, so it has not been usable in this session.

### Not verified
- Claude, at all: no live call has ever been made by this app. The first session that has the key should run one entry through the pipeline on Claude before anything else.
- Which tier the Gemini key is on (free-tier content is used by Google to improve its products).
- Anything on a real phone: the Remember form, the Core memories screens, the reminder steppers and their VoiceOver behaviour.
- gpt-5.5 or Claude on the new code paths; the real-model runs here used gpt-5.4-mini.

### Commits and merges on main (all pushed)
- 5b29eb4 merge of second-self-remember-this; f43175f merge of second-self-model-and-reminder-settings; then the wrap-up merge that carries this entry and the test fix.

### Decisions for Natan
1. Speech service, still open. Recommended: AssemblyAI, with Deepgram to compare; whisper-1 ends 2027-02-26, and with Claude for everything else it is the only thing OpenAI still does here.
2. Confirm the Gemini key is on a paid project (Google AI Studio, API keys page). Recommended: check before journaling real entries.
3. Record in the spec's Decision log: Claude for handwriting and language, Gemini embeddings, core memories can be made by hand. Recommended: yes; not done from the cloud.
