# Second Self

A private journal for one owner (Natan). Entries go in as text, voice, a photo of a handwritten
page, or video; a background pipeline turns them into text, splits them into moments, reads out
people, plans and things done, and proposes tasks, schedule items and reminders that nothing acts
on until he accepts them.

Shared rules for every agent: `docs/agents/core.md` (read it first).

## Read first
- `docs/STATUS.md`, `docs/OPEN_ITEMS.md`, `docs/how-it-works/00-overview.md`.
- The spec, the source of truth: https://claude.ai/artifact/XqjSvairBsDyoNySyMKXYr (a Claude Docs
  document; read its Decision log and Open questions).
- As the task needs: `apps/api/README.md` (every setting, the pipeline, rulebooks, speech,
  production on Render, backups), `apps/app/README.md` and `apps/app/AGENTS.md` (Expo: never
  trust remembered APIs), `docs/how-it-works/` for the area you touch, `docs/decisions/`.
- History only: `docs/archive/INDEX.md` (old HANDOFF.md, the session log, old briefs).
  Speech research: `docs/research/report-speech-to-text.md`. Running the repo as a Claude Code
  project: `docs/claude-code-project.md`.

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

Needs Postgres 16+ with pgvector, and ffmpeg. There is no `.env` loading: the server reads the
shell. `npm test` also runs the app's unit tests. Deploy: none by hand; see "Deploys" below.

## Rules for this repo
- Run `npm test`, `npm run typecheck` and `npm run build` yourself before saying done or
  committing. A subagent's report is not a check.
- Fix every review finding with a regression test written first and seen failing.
- Merge flow (overrides core.md's push rules where they differ): `git fetch`, rebase the branch on
  `origin/main`, rerun the checks if anything came in, then `git merge --no-ff` into main and
  push. No pull requests. Pushes to main are fast-forwards. A session that may only push to its
  own branch pushes there and says so.
- Deploys: a push or merge to main deploys to production on Render
  (https://second-self-g6wk.onrender.com) once its GitHub checks (`.github/workflows/checks.yml`)
  pass (`autoDeployTrigger: checksPass`, since 2026-12-04). Every deploy is a short outage and
  runs migrations. Details: "Production on Render" in `apps/api/README.md`.
- Check current vendor docs before choosing a library or writing code against an API. Model
  names, prices and SDKs here are newer than memory.
- Ask before any paid run beyond a few cents and before anything dangerous or hard to undo.
  Commits, merges and pushes need no ask.
- Decisions for Natan go as plain numbered questions, the recommended option first with one line
  of why.
- Stop and report at the end of each piece: what changed, what is tested, what is not. Keep
  replies short.
- Do not start a new phase (3, 4, 5), calendar sync, hosting changes beyond Render (decision 0007) or a TestFlight
  build until Natan says so.

### Rules the build holds to
- Raw files and original transcripts are never changed or deleted. Corrections are new versions;
  replaced moments stay, marked inactive.
- An upload is confirmed when the file lands. Processing runs after, one retryable job per pass,
  and a failure never loses the entry.
- The entry date is separate from the upload date. Relative dates in an entry count from the
  entry date.
- Low-confidence words from speech or handwriting are flagged.
- Every pass records its input, output, model, cost and rule version in `pipeline_runs`.
- A rulebook version file never changes once it has been used on real data. Add `vN+1.yml`; gate
  new behaviour on its params so older versions behave exactly as before.
- Nothing becomes a task, schedule item, reminder or core memory without the owner accepting or
  making it. No built-in prompts.
- Character offsets (moments, uncertain words) are UTF-16 units on both sides.
- `packages/shared` holds every record and route: change the contract there first, then both
  sides. Neither app redefines a type.

### Secrets and privacy
- Never print, log or echo an API key or any part of one. Never dump the environment (`env`,
  `printenv`).
- Journal text never goes to server logs or error messages.
- Secrets never go in the repository, in chat, or in a cloud environment's variables through a
  tool. The owner enters them.
- Use the `SECOND_SELF_` key names (the owner's `~/.zshrc` is shared with other projects); the
  Claude key is `SECOND_SELF_ANTHROPIC_API_KEY`, never `ANTHROPIC_API_KEY`. Full list and
  fallbacks: `docs/how-it-works/03-models-and-keys.md`.
- The Gemini key is on Google's free tier until Natan enables billing: do not send real journal
  text through it. Test text is fine.
- Deepgram is always called with `mip_opt_out=true`. AssemblyAI transcripts are deleted after
  reading; `vendor_transcripts` tracks any that are left.
- Never touch `second_self_development` (his real journal on the Mac) from a test or a check.
  Use a throwaway database, port and `STORAGE_ROOT`.

## Gotchas
- Postgres stops when a cloud container restarts: `service postgresql start`.
- Cloud keys for OpenAI, Gemini, AssemblyAI and Deepgram are network secrets added by the session
  proxy, so no variable holds them. Run the server with `NODE_USE_ENV_PROXY=1` and placeholder
  keys (`SECOND_SELF_OPENAI_API_KEY=proxy-injected`, and the same for
  `SECOND_SELF_GEMINI_API_KEY`, `SECOND_SELF_ASSEMBLYAI_API_KEY`, `SECOND_SELF_DEEPGRAM_API_KEY`);
  the proxy puts the real key on the wire. The Claude key is a real variable; a changed value
  needs a new session.
- On the Mac, Postgres with pgvector is on port 5433: `PGHOST=/tmp PGPORT=5433`.
- A test database name must not contain digits. Agents running tests at the same time each need
  their own: `TEST_DATABASE_URL=postgres:///second_self_<name>_test`, and their own `STORAGE_ROOT`.
- Tests clear every AI setting and key and refuse non-local hosts. A test that needs a provider
  points it at a local stand-in.
- A production build on plain http needs `FORCE_SSL=false`, `SETUP_TOKEN`, and
  `MIGRATE_ON_BOOT=true` (`apps/app/e2e/run.sh` sets them).
- Changing `SECRET_KEY_BASE` locks the owner out of the second factor until he sets up a new
  authenticator app with his password and a recovery code (decision 0009).
- Nothing native has run on a device or simulator yet;
  `docs/archive/handoff-ios-simulator-check.md` is the brief for that.

## End of task
- Update `docs/STATUS.md`, `docs/OPEN_ITEMS.md` and `docs/FINDINGS.md`; write a decision record in
  `docs/decisions/` for a hard-to-reverse choice; update the `docs/how-it-works/` file if a flow
  changed (core.md "Start and finish every task").
- Log each piece in `docs/progress.md`: append with `cat >>`, never rewrite it. Also give what,
  why, hashes, checks run and what is not verified in the commit message and final report.
