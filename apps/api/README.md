# Second Self API

The backend: TypeScript on Node 22. Fastify for HTTP, Kysely over `pg` for
Postgres (with pgvector), pg-boss for the job queue, ffmpeg for media. Every
client action goes through this API; its routes and JSON are defined once in
`packages/shared`.

It needs Postgres 16 with the `vector` extension available, and `ffmpeg` and
`ffprobe` on the path.

## Commands

Run from `apps/api`, or from the repository root with `--workspace @second-self/api`.

```sh
npm run dev            # server on :3000 with the job worker inside it, restarting on change
npm test               # vitest, against a real Postgres (created and migrated on first run)
npm run typecheck
npm run build          # bundles to dist/
npm start              # node dist/server.js
npm run worker         # the job worker alone, when the server runs with JOBS_IN_PROCESS=false

npm run migrate        # apply migrations/, then sync the rulebooks
npm run rulebooks:sync # mirror rulebooks/ into the database
npm run pipeline:rerun -- --passes segment,connect --from 2026-11-01 --to 2026-11-30 --segment-version 2
```

In development and test the server migrates on boot. In production it does not:
run `npm run migrate` as a deploy step (or set `MIGRATE_ON_BOOT=true`). A
production deploy needs `dist/` together with `migrations/`, `rulebooks/` and
`config/`.

## Environment

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | `development` (default), `test` or `production` |
| `PORT`, `HOST` | Where to listen. Default `3000` on `0.0.0.0`. |
| `DATABASE_URL` | Postgres. Required in production. Default in development: `postgres:///second_self_development`. `postgres:///name` means the local socket as the current system user (`PGHOST`, `PGUSER` override). The socket folder defaults to `/tmp` on macOS and `/var/run/postgresql` elsewhere; a server on a port other than 5432 needs `PGPORT`. |
| `TEST_DATABASE_URL` | The database tests wipe between cases. Default `postgres:///second_self_api_test`. Tests never read `DATABASE_URL`. |
| `SECRET_KEY_BASE` | Signs CSRF tokens, upload ids and local media links. Required in production. Keep it stable. |
| `ENCRYPTION_KEY` | Encrypts the second-factor secret. Defaults to `SECRET_KEY_BASE`, so changing either locks the owner out. |
| `SETUP_TOKEN` | Must be given to create the account. Always required in production. |
| `FORCE_SSL=false` | Only for trying a production build on localhost: drops the HTTPS redirect, HSTS and the cookies' Secure flag. |
| `PUBLIC_URL` | The address clients reach this server at, when it cannot be read off the request. |
| `CORS_ORIGINS` | Comma-separated origins allowed to call the API with credentials (the Expo web dev server). |
| `WEB_DIST` | The built web app to serve. Default `../app/dist`. Missing is fine. |
| `JOBS_IN_PROCESS=false` | Do not run the job worker inside the server. |
| `JOB_CONCURRENCY` | Jobs run at once per queue. Default 2. |
| `MIGRATE_ON_BOOT=true` | Migrate when a production process starts. |
| `LOG_LEVEL` | Default `info`. The request log carries the route pattern only, never URLs or content. |
| `STORAGE_ROOT` | Local disk storage. Default `./storage`. |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Any S3-compatible store. Setting `S3_BUCKET` switches storage to it. |
| `SECOND_SELF_ANTHROPIC_API_KEY` | The Claude key, read before `ANTHROPIC_API_KEY` (an empty value counts as unset). A shell that runs Claude Code reads `ANTHROPIC_API_KEY` for itself, so this app-specific name keeps the two from colliding; `ANTHROPIC_API_KEY` still works when it is not set. The key goes only to `https://api.anthropic.com` (or `SECOND_SELF_ANTHROPIC_BASE_URL`, used by the tests' stand-in); a shell's `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, profile, `ANTHROPIC_CUSTOM_HEADERS` and `ANTHROPIC_LOG` are ignored, and with no key Claude is not configured. |
| `SECOND_SELF_ANTHROPIC_WORKSPACE_ID` | Optional. Needed only when the Claude key works for every workspace: Anthropic then refuses each request that does not name one, and this id is sent with every Claude request as the `anthropic-workspace-id` header. Find it on the workspace's page in the Claude Console; it starts with `wrkspc_`. A shell's `ANTHROPIC_WORKSPACE_ID` is ignored. |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | Provider keys. Gemini is used for embeddings only. Use a Gemini key from a project with billing on: on the free tier Google uses what you send to improve its products. |
| `AI_SPEECH_TO_TEXT`, `AI_VISION`, `AI_LLM`, `AI_EMBEDDING` | `provider:model`, or `none`. Defaults follow from the keys present: speech `openai:whisper-1`; handwriting and language `claude:claude-opus-5-5`, else `openai:gpt-5.5`; embedding `gemini:gemini-embedding-2@1536`, else `openai:text-embedding-3-small`. A Gemini model may end in `@size` (128 to 3072, default 1536); the size is part of the name stored with each vector, so after a change of model or size, search by meaning ignores older entries until they are re-embedded with `npm run pipeline:rerun -- --passes connect` (it queues the work; the server or `npm run worker` does it). With an OpenAI key already set, adding `GEMINI_API_KEY` is such a change: it switches the default to Gemini, and search by meaning ignores every older entry until that command is run. Each embedding model sets its own cut-off for how close a meaning must be. |
| `AI_LLM_SEGMENT`, `AI_LLM_EXTRACT`, `AI_LLM_RESOLVE`, `AI_LLM_SUMMARY`, `AI_LLM_PROPOSE` | A language model for one pass only, `provider:model` or `none`: splitting into moments (segment), reading people and plans (extract), matching unclear names (resolve), connect's summary sheets (summary), and propose's done-match (propose). Unset, the pass uses `AI_LLM` and its defaults. `none` is "no language model" for that pass alone: segment falls back to the rules, extract records a skipped run, resolve leaves unclear names to you, no summary sheets are written, and nothing is marked done from the evening entry. Each pipeline run records the model that answered; the settings screen lists the passes whose model differs from `AI_LLM`. |
| `REMINDER_NUDGE_MINUTES`, `REMINDER_MAX_NUDGES` | The server's defaults for how long an unanswered reminder waits before nudging again (default 60), and how many notifications in a row go unanswered before it becomes a check-in (default 3). The owner's own settings, made in the app, take their place when set. Each must be a whole number in the range the app offers (5 to 1440 minutes, 1 to 10 notifications), or the server refuses to start. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push. Make a key pair once with `npx web-push generate-vapid-keys`. The subject is a `mailto:` or `https:` address the push service can contact; it defaults to `PUBLIC_URL`. |
| `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | iPhone push. The key is the contents of the `.p8` file from the Apple developer account (line breaks may be written as `\n`); the bundle id is the app's. |
| `APNS_ENVIRONMENT` | `production` (default: TestFlight and App Store builds) or `development` (a development build). `APNS_HOST` overrides the address outright. |

With a bucket, clients upload to it directly, so it needs a CORS rule allowing
`PUT` from the app's origin with the `Content-Type` and `Content-MD5` headers.
On local disk the API refuses to write over a file once it belongs to an input.
A bucket's presigned upload link stays valid for an hour, so turn on bucket
versioning if you want that same guarantee from storage itself.

## Sessions

Two forms, chosen by `session` in the sign-in and setup requests.

- `cookie` (default, the web app): an httpOnly, SameSite=Strict cookie. Every
  request that changes something must send the CSRF token from the session
  response in `X-CSRF-Token`.
- `token` (the iPhone app): the response carries a bearer token once; send it as
  `Authorization: Bearer …`. No cookies are set and no CSRF token is needed.

## Jobs

One job per pipeline pass: `pipeline.normalize` and `pipeline.segment` per
input, then `pipeline.extract`, `pipeline.resolve`, `pipeline.connect` and
`pipeline.propose` per entry. An entry's jobs form a chain; each does only the
work that is missing and queues the next. A provider outage is retried up to
five times with a growing delay. The entry and its files are already stored
before the first job runs.

An entry is captured once its inputs are read and split into moments. If
normalize or segment cannot finish, the entry is marked failed. The passes
after that only add to it: if one fails, its pipeline run says why, the entry
is still ready, and the pass can be run again.

## The passes

| Pass | What it does | Model |
| --- | --- | --- |
| normalize | Transcribes audio and video, reads photographed pages, keeps typed text | speech-to-text, vision |
| segment | Splits the transcript into moments | language model; rules without one |
| extract | Finds the people, places, projects and interests each moment mentions, and its events, accomplishments, intentions and self-descriptions. Every quote is checked against the moment's own text. | language model; skipped without one |
| resolve | Matches each mention to a known entity by name, alias or relation; asks the model when a name only resembles one; asks you (a question in the inbox) when it cannot tell | language model, only for unclear names |
| connect | Embeds moments; links entities mentioned together and recounts them; keeps each entity's summary sheet current | embedding; language model for sheets |
| propose | Turns intentions into suggestions (task, reminder, schedule item, goal) by the rules in its rulebook; marks an open task or planned item done when an entry certainly says it is | language model, only for the done-match |

Date words ("tomorrow", "by Friday") are classified by the model and turned
into dates in code (`src/domain/when.ts`), counted from the day the entry is
about, in the owner's time zone.

Derived rows are never deleted. When an entry's text is corrected, what was
read from the old moments is superseded, suggestions still waiting from them
are withdrawn, and what you already decided stays.

To read entries captured before these passes existed:

```sh
npm run pipeline:rerun -- --passes extract,resolve,connect,propose --from 2026-11-01 --to 2026-11-30
```

## The inbox, and what comes of it

The pipeline proposes; nothing becomes a task, a schedule item or a reminder
until it is accepted. Routes and shapes are in `packages/shared/src/phase2.ts`.

- **Accept** makes the thing (`tasks`, `events`, `reminders`, or for a goal a
  `core_memories` row with its first step as a task), each pointing back at its
  suggestion. Accepting with `changes` is an edit: only the fields that really
  differ are kept in `decision`. `POST /api/suggestions/accept` takes a whole
  plan in one call, all or none.
- **Dismiss**, **answer** (questions and check-ins) and **reopen** complete the
  set. Every decision stays on the suggestion beside its `rule_version`.
- **Reopen** is undo: back to pending, and what accepting made is put aside,
  not deleted (an open task dropped, a planned item skipped, a live reminder
  cancelled, a goal archived). An answer cannot be reopened (`409 not_reversible`).
- Deciding something already decided is `409 already_decided`. A request that
  cannot be carried out is `422 invalid` with a sentence the owner can read.

## Core memories, by hand

Routes and shapes are in `packages/shared/src/memories.ts`. Nothing here is
automatic; the memory core that builds them itself is phase 3.

- `POST /api/memories` makes one from a moment: your statement, a kind, and
  optionally an exact quote from the moment (spacing aside; otherwise the whole
  moment) and a note. It starts at level 3, Active, "Marked by you", rule
  version `manual`, with one evidence row and one `level_changes` row.
- `POST /api/memories/:id/evidence` adds a passage (the same moment and quote
  twice is kept once); `PATCH .../evidence/:evidence_id` sets its note;
  `DELETE .../evidence/:evidence_id` removes it, except the last (`409
  last_evidence`). That is the only delete.
- `PATCH /api/memories/:id` changes the statement and kind, sets the level to
  4, 3 or 2, and archives (level 0) or brings back (the level it had). Every
  level change is a `level_changes` row.
- A goal accepted in the inbox is made the same way. Reopening it archives the
  memory; accepting it again brings the same one back.

Entities (people, places, projects, interests) are written by the pipeline and
read here. Their counts and dates are always worked out from live mentions:
active, in a moment that still stands, in an entry that is not archived.

## Reminders and notifications

A pg-boss schedule (`reminders.fire`, every minute) sends each due reminder once
and marks it `sent`. Unanswered, it nudges again after the owner's
`reminder_nudge_minutes` (5 to 1440, set with `PATCH /api/account`, null for the
default `REMINDER_NUDGE_MINUTES`). After `reminder_max_nudges` (1 to 10, default
`REMINDER_MAX_NUDGES`) notifications in a row with no answer it stops,
becomes `converted`, and a check-in appears in the inbox in its place, with
three answers: `done` (close it and mark its task or schedule item done), `keep`
(set it again for the same time tomorrow) and `drop` (cancel it and let the task
or schedule item go). There is no daily cap and there are no quiet hours.

A change to those settings applies to nudges not yet scheduled: a reminder
already waiting keeps the time of its next nudge. At that time the settings in
effect decide: if it has been sent as many times as the new count allows, it
becomes a check-in; otherwise it nudges, and the nudge after uses the new delay.
`GET /api/session` carries the values in effect and the defaults
(`user.reminders`).

A reminder becomes `sent` on time whether or not any device could be reached.
Delivery goes through one interface (`src/notify`) with a channel per kind of
device, registered through `POST /api/devices`:

- `web`: the browser's `PushSubscription` as a JSON string. Sent with web push,
  encrypted for that browser, signed with the VAPID key. The service worker
  receives `{ "reminder_id": 12, "title": "…" }`.
- `ios`: the APNs device token. Sent to Apple over HTTP/2 with a token signed by
  the team's key: `{ "aps": { "alert": "<title>", "sound": "default" }, "reminder_id": 12 }`.

The payload is the reminder's id and its title, nothing else. A device the push
service says is gone is forgotten. `GET /api/push` says which channels the
server has credentials for.

## Coming from the Rails app

`npm run migrate` adopts a database the Rails app built, in place: domain tables
keep their names and data, timestamps become `timestamptz`, Active Storage's
tables fold into `files` with every key kept, and Solid Queue's tables go. Local
media stays where it is: point `STORAGE_ROOT` at the old `storage` directory (or
move it to `apps/api/storage`). The second-factor secret Rails encrypted cannot
be read here, so an account created under Rails cannot sign in until its
second factor is set up again.
