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
