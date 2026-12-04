# Second Self

A private journal for one owner (Natan). Entries go in as text, voice, a photo
of a handwritten page, or video. A background pipeline turns them into text,
splits them into moments, reads out people, plans and things done, and proposes
tasks, schedule items and reminders that nothing acts on until he accepts them.

Spec, the source of truth: https://claude.ai/artifact/XqjSvairBsDyoNySyMKXYr
(a Claude Docs document; read its Decision log and Open questions).

Read next, as the task needs: `HANDOFF.md` (where things stand, what is not
verified, what waits on Natan), `apps/api/README.md` (every setting, the
pipeline, rulebooks, speech, production), `apps/app/README.md` and
`apps/app/AGENTS.md` (Expo: never trust remembered APIs), and the end of
`progress-local-setup.md` (the running log of every session).

## Layout

- `apps/api`: Node 22, Fastify 5, Kysely over `pg`, pg-boss jobs, ffmpeg, vitest.
- `apps/app`: one Expo codebase for the iPhone app and the web app. Phone and
  browser differences are paired `*.native.ts(x)` / `*.web.ts(x)` files.
- `packages/shared`: zod schemas and types for every record and route. Change
  the contract here first, then both sides. Neither app redefines a type.
- `apps/api/migrations`: numbered SQL, applied in order.
- `apps/api/rulebooks/<pass>/vN.yml`: versioned instructions per pipeline pass.
- `apps/app/e2e`: browser checks, test media, and `run.sh` to run one.

## Commands

```sh
npm install
npm test            # backend tests; creates and migrates its own database
npm run typecheck   # all three packages
npm run build       # web app into apps/app/dist, API into apps/api/dist
npm run dev         # builds the web app, API on :3000 serves it
apps/app/e2e/run.sh phase2-screens.cjs   # one browser check, fresh database
npm run speech:compare -- --file <audio> # speech services side by side
```

Needs Postgres 16+ with pgvector, and ffmpeg. There is no `.env` loading: the
server reads the shell.

## How Natan wants the work done

- Implement on Opus at medium effort, in a subagent with its own git worktree
  and branch. Then an Opus high review in a fresh context, given only a written
  brief and the diff. Fix every finding with a regression test written first
  and seen failing.
- Run `npm test`, `npm run typecheck` and `npm run build` yourself before
  saying done or committing. A subagent's report is not a check.
- Commit only your own files with explicit `git add <paths>`, never
  `git add -A`. Never rewrite history.
- Before merging: `git fetch`, rebase the branch on `origin/main`, rerun the
  checks if anything came in, then `git merge --no-ff` into main and push. No
  pull requests. Pushes to main are fast-forwards. A session that may only push
  to its own branch pushes there and says so.
- Check current vendor docs before choosing a library or writing code against
  an API. Model names, prices and SDKs here are newer than memory.
- Ask before any paid run beyond a few cents and before anything dangerous or
  hard to undo. Commits, merges and pushes need no ask.
- Decisions for Natan go as plain numbered questions, the recommended option
  first with one line of why.
- Stop and report at the end of each piece: what changed, what is tested, what
  is not. Keep replies short.
- Log each piece in `progress-local-setup.md`: append with `cat >>`, never
  rewrite it. Record what, why, hashes, checks run, and what is not verified.
- Do not start a new phase (3, 4, 5), calendar sync, hosting or a TestFlight
  build until Natan says so.

## Rules the build holds to

- Raw files and original transcripts are never changed or deleted. Corrections
  are new versions; replaced moments stay, marked inactive.
- An upload is confirmed when the file lands. Processing runs after, one
  retryable job per pass, and a failure never loses the entry.
- The entry date is separate from the upload date. Relative dates in an entry
  count from the entry date.
- Low-confidence words from speech or handwriting are flagged.
- Every pass records its input, output, model, cost and rule version in
  `pipeline_runs`.
- A rulebook version file never changes once it has been used on real data.
  Add `vN+1.yml`; gate new behaviour on its params so older versions behave
  exactly as before.
- Nothing becomes a task, schedule item, reminder or core memory without the
  owner accepting or making it. No built-in prompts.
- Character offsets (moments, uncertain words) are UTF-16 units on both sides.

## Secrets and privacy

- Never print, log or echo an API key or any part of one. Never dump the
  environment (`env`, `printenv`).
- Journal text never goes to server logs or error messages.
- Secrets never go in the repository, in chat, or in a cloud environment's
  variables through a tool. The owner enters them.
- Provider keys have `SECOND_SELF_` names: `SECOND_SELF_OPENAI_API_KEY`,
  `SECOND_SELF_ANTHROPIC_API_KEY`, `SECOND_SELF_GEMINI_API_KEY`,
  `SECOND_SELF_ASSEMBLYAI_API_KEY`, `SECOND_SELF_DEEPGRAM_API_KEY`. Use them:
  the owner's `~/.zshrc` is shared with other projects. The generic name
  (`OPENAI_API_KEY` and so on) is read only as a fallback when the
  `SECOND_SELF_` one is unset or empty.
- The Claude key is `SECOND_SELF_ANTHROPIC_API_KEY`, never `ANTHROPIC_API_KEY`
  (a Claude Code shell uses that name for itself). The app's Claude client
  takes nothing else from the shell. `SECOND_SELF_ANTHROPIC_WORKSPACE_ID` is
  needed only for a key that works for every workspace.
- The Gemini key is on Google's free tier until Natan enables billing: do not
  send real journal text through it. Test text is fine.
- Deepgram is always called with `mip_opt_out=true`. AssemblyAI transcripts are
  deleted after reading; `vendor_transcripts` tracks any that are left.
- Never touch `second_self_development` (his real journal on the Mac) from a
  test or a check. Use a throwaway database, port and `STORAGE_ROOT`.

## Models in use

Set with `AI_SPEECH_TO_TEXT`, `AI_VISION`, `AI_LLM`, `AI_EMBEDDING`
(`provider:model` or `none`) and per-pass `AI_LLM_SEGMENT|EXTRACT|RESOLVE|SUMMARY|PROPOSE`.
With every key present the defaults are: Claude Opus 5.5 for language and
handwriting, AssemblyAI for speech (then Deepgram, then whisper-1), Gemini
embeddings. All have run live. A cheaper language model that has also run
here is `openai:gpt-5.4-mini` (it has no entry in `config/ai_prices.yml`, so
its cost is not recorded).

## Things that bite

- Postgres stops when a cloud container restarts: `service postgresql start`.
- Cloud keys for OpenAI, Gemini, AssemblyAI and Deepgram are network secrets
  added by the session proxy, so no variable holds them. Run the server with
  `NODE_USE_ENV_PROXY=1` and placeholder keys (`SECOND_SELF_OPENAI_API_KEY=proxy-injected`,
  and the same for `SECOND_SELF_GEMINI_API_KEY`, `SECOND_SELF_ASSEMBLYAI_API_KEY`,
  `SECOND_SELF_DEEPGRAM_API_KEY`); the proxy puts the real key on the wire.
  The Claude key is a real variable; a changed value needs a new session.
- On the Mac, Postgres with pgvector is on port 5433: `PGHOST=/tmp PGPORT=5433`.
- A test database name must not contain digits. Agents running tests at the
  same time each need their own: `TEST_DATABASE_URL=postgres:///second_self_<name>_test`.
- Tests clear every AI setting and key and refuse non-local hosts. A test that
  needs a provider points it at a local stand-in.
- A production build on plain http needs `FORCE_SSL=false`, `SETUP_TOKEN`, and
  `MIGRATE_ON_BOOT=true` (`apps/app/e2e/run.sh` sets them).
- Changing `SECRET_KEY_BASE` locks the owner out of the second factor.
- Nothing native has run on a device or simulator yet;
  `docs/handoff-ios-simulator-check.md` is the brief for that.

## Plan before code
Copied from Natan's global rules (`~/.claude/CLAUDE.md`, "Plan before code"), because cloud sessions do not read that file. Change both together.
- Before the first code edit of any task bigger than a one-line or one-spot fix (more than one file, more than about 30 changed lines, a bug whose cause is not yet known, or anything touching data, security, a migration or a state machine), write a short plan, then code: the goal and how done is checked, the files to change, the approach (and the option rejected, if any), the main risk, and the check that will prove it works.
- The plan opens with a marker line, `Plan (S|M|L):` (S = one area, under about 100 changed lines; M = several files or one subsystem; L = a feature, a phase or a cross-cutting change), in the message before the first edit. Unattended and cloud sessions write it and carry on without waiting, and copy it into the PR description or progress log.
- If the plan proves wrong mid-task, write one `Plan change:` line (what was wrong, the new approach) before continuing.
- Why: in a cross-project report (2026-12-03), sessions with a plan written before coding averaged 0.61 unresolved errors per session, against 0.78 without; task complexity was not controlled. The markers let the next report compare plan vs no plan on tasks of the same size (Natan, 2026-12-03).
