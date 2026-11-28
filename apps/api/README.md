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
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Provider keys. |
| `AI_SPEECH_TO_TEXT`, `AI_VISION`, `AI_LLM`, `AI_EMBEDDING` | `provider:model`, or `none`. Defaults follow from the keys present. |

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

## Coming from the Rails app

`npm run migrate` adopts a database the Rails app built, in place: domain tables
keep their names and data, timestamps become `timestamptz`, Active Storage's
tables fold into `files` with every key kept, and Solid Queue's tables go. Local
media stays where it is: point `STORAGE_ROOT` at the old `storage` directory (or
move it to `apps/api/storage`). The second-factor secret Rails encrypted cannot
be read here, so an account created under Rails cannot sign in until its
second factor is set up again.
