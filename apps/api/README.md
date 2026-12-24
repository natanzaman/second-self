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
npm run speech:compare -- --file walk.m4a [--providers assemblyai,deepgram,openai] [--reference walk.txt]
npm run backup:now     # one backup run straight away (see Backups)
npm run backup:restore -- --identity <file> --to-database <url> --to-storage <folder>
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
| `ENCRYPTION_KEY` | Encrypts the second-factor secret. Defaults to `SECRET_KEY_BASE`, so changing either stops the authenticator app until a new one is set up (see [below](#a-lost-phone)). |
| `SETUP_TOKEN` | Must be given to create the account. Always required in production. |
| `TRUSTED_PROXY_HOPS` | How many proxies forward requests to the server, each appending to `X-Forwarded-For`; the caller's address is read that many entries from the right. Default 3 in production (Render, see [Production on Render](#production-on-render)), 0 elsewhere (no proxy; forwarded headers ignored). 0 to 10. Behind a proxy that terminates TLS it must be at least 1, or every request looks like plain HTTP. |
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
| `SECOND_SELF_ANTHROPIC_API_KEY` | The Claude key, read before `ANTHROPIC_API_KEY` (spaces are trimmed; an empty value or only spaces counts as unset). A shell that runs Claude Code reads `ANTHROPIC_API_KEY` for itself, so this app-specific name keeps the two from colliding; `ANTHROPIC_API_KEY` still works when it is not set. The key goes only to `https://api.anthropic.com` (or `SECOND_SELF_ANTHROPIC_BASE_URL`, used by the tests' stand-in); a shell's `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, profile and `ANTHROPIC_LOG` are ignored, and with no key Claude is not configured. `ANTHROPIC_CUSTOM_HEADERS` is still read: every header it names is removed from each request, but a header name that is not a valid HTTP token makes the Claude client fail to build, so unset it if that happens. |
| `SECOND_SELF_ANTHROPIC_WORKSPACE_ID` | Optional. Needed only when the Claude key works for every workspace: Anthropic then refuses each request that does not name one, and this id is sent with every Claude request as the `anthropic-workspace-id` header. Find it on the workspace's page in the Claude Console; it starts with `wrkspc_`. A shell's `ANTHROPIC_WORKSPACE_ID` is ignored. |
| `SECOND_SELF_OPENAI_API_KEY`, `SECOND_SELF_GEMINI_API_KEY` | Provider keys, each read before its generic name (`OPENAI_API_KEY`, `GEMINI_API_KEY`), which is only a fallback; spaces are trimmed, and an empty value or only spaces counts as unset. The app-specific names keep this app's keys apart in a shell shared with other projects. Gemini is used for embeddings only. Use a Gemini key from a project with billing on: on the free tier Google uses what you send to improve its products. The OpenAI key goes only to `https://api.openai.com/v1` (or `SECOND_SELF_OPENAI_BASE_URL`, the tests' stand-in); a shell's `OPENAI_BASE_URL`, `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID`, `OPENAI_ADMIN_KEY` and `OPENAI_LOG` are ignored. `OPENAI_CUSTOM_HEADERS` is still parsed by the SDK: every header it names is removed from each request, but a header name that is not a valid HTTP token makes the OpenAI client fail to build, so unset it if that happens. The Gemini key goes only to Google's API (or `SECOND_SELF_GEMINI_BASE_URL`, the tests' stand-in). |
| `SECOND_SELF_ASSEMBLYAI_API_KEY`, `SECOND_SELF_DEEPGRAM_API_KEY` | The two speech services (see [Speech-to-text](#speech-to-text)), each read before its generic name (`ASSEMBLYAI_API_KEY`, `DEEPGRAM_API_KEY`), which is only a fallback. A value of only spaces counts as unset. When the vendor refuses the key, the message names the variable it was read from. Each key goes only to the vendor's API (`https://api.assemblyai.com`, `https://api.deepgram.com`) or to `SECOND_SELF_ASSEMBLYAI_BASE_URL` / `SECOND_SELF_DEEPGRAM_BASE_URL` (the tests' stand-ins, or AssemblyAI's EU servers at `https://api.eu.assemblyai.com`). No other variable changes where they go, and redirects are not followed. `AI_SPEECH_TO_TEXT=assemblyai` (no model) means that service's default model. |
| `SPEECH_LANGUAGES` | The languages speech detection is guided toward, as codes separated by commas. Default `en,he`. |
| `AI_SPEECH_TO_TEXT`, `AI_VISION`, `AI_LLM`, `AI_EMBEDDING` | `provider:model`, or `none`. Defaults follow from the keys present: speech `assemblyai:assemblyai-stt-3-7`, else `deepgram:nova-3`, else `openai:whisper-1`; handwriting and language `claude:claude-opus-5-5`, else `openai:gpt-5.5`; embedding `gemini:gemini-embedding-2@1536`, else `openai:text-embedding-3-small`. A Gemini model may end in `@size` (128 to 3072, default 1536); the size is part of the name stored with each vector, so after a change of model or size, search by meaning ignores older entries until they are re-embedded with `npm run pipeline:rerun -- --passes connect` (it queues the work; the server or `npm run worker` does it). With an OpenAI key already set, adding a Gemini key is such a change: it switches the default to Gemini, and search by meaning ignores every older entry until that command is run. Each embedding model sets its own cut-off for how close a meaning must be. |
| `AI_LLM_SEGMENT`, `AI_LLM_EXTRACT`, `AI_LLM_RESOLVE`, `AI_LLM_SUMMARY`, `AI_LLM_PROPOSE` | A language model for one pass only, `provider:model` or `none`: splitting into moments (segment), reading people and plans (extract), matching unclear names (resolve), connect's summary sheets (summary), and propose's done-match (propose). Unset, the pass uses `AI_LLM` and its defaults. `none` is "no language model" for that pass alone: segment falls back to the rules, extract records a skipped run, resolve leaves unclear names to you, no summary sheets are written, and nothing is marked done from the evening entry. Each pipeline run records the model that answered; the settings screen lists the passes whose model differs from `AI_LLM`. |
| `AI_MONTHLY_LIMIT_USD` | The monthly model budget in dollars. Default `25`; `none` or `0` switches it off. A value that is not a number stops the server from starting. See [The monthly budget](#the-monthly-budget). |
| `REMINDER_NUDGE_MINUTES`, `REMINDER_MAX_NUDGES` | The server's defaults for how long an unanswered reminder waits before nudging again (default 60), and how many notifications in a row go unanswered before it becomes a check-in (default 3). The owner's own settings, made in the app, take their place when set. Each must be a whole number in the range the app offers (5 to 1440 minutes, 1 to 10 notifications), or the server refuses to start. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push. Make a key pair once with `npx web-push generate-vapid-keys`. The subject is a `mailto:` or `https:` address the push service can contact; it defaults to `PUBLIC_URL`. |
| `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | iPhone push. The key is the contents of the `.p8` file from the Apple developer account (line breaks may be written as `\n`); the bundle id is the app's. |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_AGE_RECIPIENT` | Nightly encrypted backups to an S3-compatible bucket (see [Backups](#backups)). All five, or none: backups are off with none, and the server refuses to start with only some. |
| `BACKUP_S3_REGION`, `BACKUP_S3_FORCE_PATH_STYLE` | The bucket's region (default `auto`, what R2 takes) and path-style addressing (`true`; off by default). |
| `BACKUP_CRON` | When the backup runs, as five-field cron in UTC. Default `17 3 * * *` (03:17 UTC). |
| `BACKUP_KEEP_DAYS` | Complete database dumps older than this are deleted from the bucket (the newest dump of a fully good run is always kept). Default 30, 1 to 3650. Files are never deleted. |
| `BACKUP_PG_DUMP` | The `pg_dump` to run. Default `pg_dump` on the `PATH`; the Docker image sets PostgreSQL 17's. |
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

Every route needs a signed-in owner unless its route config says `public: true`
(the session and setup routes, `/up`, `/`, the web app's files and its shell
for screens) or `tokenSigned: true` (upload and media links signed by this
server). A new route is behind the sign-in, wherever it is mounted, until it
says otherwise (`src/http/auth.ts`). An unknown address under `/api/`, however
it is spelled, answers 401 signed out and 404 signed in.

A session lasts 30 days from its last use. The owner manages them in Settings
(`src/http/routes/account.ts`, behind the sign-in like everything else):

- `GET /api/account/sessions` lists every signed-in browser and phone: kind,
  user agent, when it signed in and was last used, and which one is asking.
  Never the token or its digest.
- `DELETE /api/account/sessions/:id` ends one; `DELETE /api/account/sessions`
  ends every one but the one asking. Ending another session needs a current
  code from the authenticator app or a recovery code (spent) in the body, so a
  stolen session cannot sign the owner out over and over; ending one's own is
  signing out and needs nothing. For a lost phone: end its session, then
  change the password.
- `POST /api/session` with `end_other_sessions: true` (the sign-in screen's
  "Sign out everywhere else") signs every other device out once the password
  and code are right, so a full sign-in is always a way back in.
- `POST /api/account/password` needs the current password and a code from the
  authenticator app or a recovery code (spent), and ends every other session.
- `POST /api/account/recovery-codes` needs a current code from the app; it
  replaces the old codes and returns the new ones once.

Wrong passwords and codes on these count against the same throttle as signing
in.

A code is spent, and what it was for is written, in one transaction that locks
the account's row (`spendAndWrite` in `src/auth/users.ts`): the authenticator
secret, the password if it was checked, and the asking session must still be
what they were when the secrets were checked, or the answer is the same 401 and
nothing is spent. A new session at sign-in is added under the same lock. So a
request already on its way when the authenticator or the password is replaced
changes nothing afterwards, and a sign-in that finishes first is ended by the
change. New code that replaces an account secret or adds a session must go
through that lock, with any slow hashing done before it.

### A lost phone

The password and one recovery code set up a new authenticator app, from the
sign-in screen (recovery code step, "Lost your phone?") or from Settings
(`docs/decisions/0009-new-authenticator.md`):

1. `POST /api/authenticator` checks both, limited and answered exactly like
   signing in. It stores nothing and does not spend the code: the new secret
   goes back to the client, with a signed `reset_id` good for 15 minutes.
2. `POST /api/authenticator/confirm` takes a code from the new app. In one
   transaction the new secret and 8 new recovery codes replace the old ones,
   every session ends, every device's notifications stop (its `devices` row
   goes, the lost phone's too), and this client gets a new session. Until then
   everything old keeps working. A `reset_id` is dead once the password changed or its
   recovery code is gone, so it works once.

The app registers its own device for notifications again after the switch, and
after any sign-in, if they were on. It also keeps a note on the device, with no
secret in it, from just before the confirm until new recovery codes are marked
as saved: if the reply was lost or the page closed, the sign-in screen and
Settings say that the new codes may be missing and how to make others
(`apps/app/src/lib/newAuthenticator.ts`).

The stored secret is never read, so this is also the way back in when the
server can no longer decrypt it. It cuts off a thief who holds the phone and
its authenticator app. Whoever has the password and a recovery code can take
the account over, so keep the two apart. With no recovery code left there is
still no way in: make new ones in Settings before they run out.

## Jobs

One job per pipeline pass: `pipeline.normalize` and `pipeline.segment` per
input, then `pipeline.extract`, `pipeline.resolve`, `pipeline.connect` and
`pipeline.propose` per entry. An entry's jobs form a chain; each does only the
work that is missing and queues the next. A provider outage is retried up to
five times with a growing delay. The entry and its files are already stored
before the first job runs.

A job may run for an hour (three for normalize, which can wait on a long
transcription) before pg-boss gives it to a retry. Each pipeline queue also
asks for a heartbeat every 30 seconds (`heartbeatSeconds: 60`): pg-boss sends
it for as long as the worker runs the job, so a live job keeps its claim, but a
job whose worker died (a crash, a restart mid-job) is retried within about two
minutes, and the entry stops showing "processing" for an hour. Nothing is
failed at boot, since a Render deploy starts the new instance while the old
one is still finishing its jobs.

Only one chain works on an entry at a time, and the newest request wins. Each
request (an upload, a retry, a date change, an added input, a corrected
transcript) gives the entry a new chain id (`entries.pipeline_chain`); a job of
an older chain stops quietly at its next step. Each job holds a per-entry
Postgres advisory lock while it works, on a small pool of its own, so a newer
chain waits for an older job already mid-pass and then reads what it wrote.
Passes an unfinished chain was asked to redo (`entries.pipeline_owed`) carry
into the chain that replaces it, so a retry never drops what a date change
asked for; a forced pass is dropped from it once done, so a later retry does
not pay for it again. The entry also records how many of the chain's steps are
done (`entries.pipeline_step`), marked before the next job is queued: a job the
queue hands out twice, or late, does its work once and the chain never splits.
If the lock's connection is lost mid-pass, the work is told to stop and the
job is retried under a fresh lock. Whatever goes wrong around a pass (waiting
for the lock, the database) is retried too; on the last attempt the entry is
marked failed, so it never stays "processing" with no job left. A new chain is
committed only once its first job is queued; if that cannot be queued, the
entry says processing could not start.

An entry is captured once its inputs are read and split into moments. If
normalize or segment cannot finish, the entry is marked failed. The passes
after that only add to it: if one fails, its pipeline run says why, the entry
is still ready, and the pass can be run again.

Every hour the `uploads.cleanup` job clears away uploads that can never
become an entry: a file record with no input whose bytes never landed (or
landed short) a day after its upload link expired, and a local `.part` file
untouched for a day. An upload whose bytes fully landed is never removed, even
with no entry yet: the phone's offline outbox may make the entry days later. A file
that cannot be checked (anything but "not there") is left for the next round.

Every night, when backups are set up, the `backup.nightly` job backs up the
database and every new file (see [Backups](#backups)). It may run for twelve
hours before pg-boss hands it to a retry, since the first run uploads every
file; the run stops itself after eleven.

## The passes

| Pass | What it does | Model |
| --- | --- | --- |
| normalize | Transcribes audio and video, reads photographed pages, keeps typed text | speech-to-text, vision |
| segment | Splits the transcript into moments | language model; rules without one |
| extract | Finds the people, places, projects and interests each moment mentions, and its events, accomplishments, intentions and self-descriptions. Every quote is checked against the moment's own text. | language model; skipped without one |
| resolve | Matches each mention to a known entity by name, alias or relation; asks the model when a name only resembles one; asks you (a question in the inbox) when it cannot tell | language model, only for unclear names |
| connect | Embeds moments; links entities mentioned together and recounts them; keeps each entity's summary sheet current | embedding; language model for sheets |
| propose | Turns intentions into suggestions (task, reminder, schedule item, goal, and from `propose@3` an offer to start a track) by the rules in its rulebook; marks an open task or planned item done when an entry certainly says it is; from `propose@4` ticks a daily or weekly track for the day it happened when certain, and leaves a `done_check` in the inbox for anything probable (tracks, tasks, schedule items; an avoid track only asks about a slip) | language model, only for the done-match |

### The monthly budget

`AI_MONTHLY_LIMIT_USD` (default $25) is a ceiling on what the passes spend on
models in a month. This month's spend is the sum of `pipeline_runs.cost_usd`
since the first of the month in the owner's time zone. A run whose model has
no price in `config/ai_prices.yml` records no cost (`cost_usd` is null), so it
cannot be counted: with such a model the ceiling does not hold. Search's query
embeddings are not pipeline runs and are not counted or stopped.

Before each paid model call a pass checks the ceiling. Once the month's spend
has reached it:

- normalize does not send a recording to speech or a page to handwriting
  reading; the input says it is paused. Typed text needs no model and is read.
- segment splits the entry by the rules instead, so the entry is still
  captured; its run records why (`for_budget`), and a retry once the budget
  allows splits it again by the model.
- resolve still matches names it knows; names it would have asked the model
  or the embeddings about are decided by name alone, and the unclear ones
  become questions for you, as when no model is configured.
- extract, connect's embeddings and summary sheets, and propose's done-match
  wait: nothing is called and nothing is half-written. Suggestions from
  intentions already read, and links, need no model and are still made.
- The entry shows "Paused: this month's model budget of $25 is used up. Raise
  AI_MONTHLY_LIMIT_USD or wait until next month." Try again does what waited.

The settings screen and `GET /api/status` show the month's spend
(`spend_month_usd`) and the ceiling (`monthly_limit_usd`, null for none). A
pass checks before each of its paid calls, counting what it has spent so far,
so it goes past the ceiling by at most one call. A run that fails part-way
still records the cost of the calls it already paid for.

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

## Speech-to-text

Three services can transcribe recordings. With `AI_SPEECH_TO_TEXT` unset, the
first whose key is present is used: **AssemblyAI** (`assemblyai-stt-3-7`),
then **Deepgram** (`nova-3`), then OpenAI **`whisper-1`** (deprecated; OpenAI
shuts it down on 2027-02-26). `AI_SPEECH_TO_TEXT=deepgram:nova-3` (or any
`provider:model`) overrides that. Status and Settings show the one in use. Why
these two: `docs/research/report-speech-to-text.md`.

| | AssemblyAI | Deepgram | whisper-1 |
| --- | --- | --- | --- |
| Request | Upload the file, submit, poll (3 s, growing to 15 s), read words and paragraphs, then delete the transcript; 90 minutes at most in all | One `POST /v1/listen` with the file as the body; 20 minutes at most | One request per 10-minute chunk |
| Long files | Whole (up to 2.2 GB uploaded, 10 hours) | Whole (up to 2 GB; Deepgram stops a request after 10 minutes of processing) | Cut into chunks with ffmpeg |
| Each word | Times in ms, confidence 0 to 1 | Times (seconds, kept as ms), confidence 0 to 1, "a calibrated probability" | Times only; confidence per segment |
| Options sent | `speech_models: [model]`, `language_detection: true` with `expected_languages`, `punctuate`, `format_text`, `disfluencies: false` | `model`, `language=multi` with a `language_hint` per language, `smart_format`, `punctuate`, `paragraphs`, `mip_opt_out=true` | `verbose_json`, word and segment times |
| Language | Detected (included in the price); Hebrew is among `assemblyai-stt-3-7`'s 32 languages | Detected and switched between by nova-3's multilingual mode; its `detect_language` feature does not list Hebrew | Detected |
| Price (pay as you go) | $0.21 an hour | $0.0052 a minute multilingual ($0.312 an hour); $0.0043 with a fixed language | $0.006 a minute |

The language is never forced. Detection is guided toward `SPEECH_LANGUAGES`
(comma-separated codes, default `en,he`); the language heard is stored with the
transcript and in the normalize run. A key the vendor refuses, or an account out
of credit (401, 402, 403), is treated like a missing key: the entry says what to
fix, the recording stays stored, and processing it again works once it is fixed.

Filler words, stutters and false starts are left out (`disfluencies: false`;
Deepgram's `filler_words` is off by default), as whisper-1 does.

**Privacy, always on.** These are not settings:

- Every Deepgram request carries `mip_opt_out=true`. It is built into the one
  URL the provider makes; there is no way to send audio without it.
- Every AssemblyAI transcript's id is recorded (table `vendor_transcripts`)
  the moment AssemblyAI returns it, and the transcript is deleted
  (`DELETE /v2/transcript/{id}`) once it has been read or has failed.
  AssemblyAI's docs say that deletes the uploaded audio "immediately" too. If
  the wait runs out or the job is stopped, the transcript is left on record
  and the job's retry resumes it rather than uploading again. (The delete docs
  say nothing about deleting a transcript still queued or processing, so the
  app does not try.) A delete that fails, and a pending transcript no job came
  back for within a day, are deleted by the `speech.cleanup` job every fifteen
  minutes; the row goes once AssemblyAI confirms. A failed delete is logged as
  `AssemblyAI transcript <id> was not deleted (<status>)`, the id being no
  secret; the upload link is never stored or logged.
- Two cases this cannot close: an upload whose submit then fails (there is no
  API to delete an upload; AssemblyAI deletes it after 24 to 48 hours), and a
  submit whose answer is lost after AssemblyAI created the transcript (its id
  was never seen; it expires after 30 days, or sooner with a time-to-live set on
  the dashboard).
- A speech request has 90 minutes at most, and the normalize job three hours
  before the queue gives it up; when it does, the job's stop signal stops the
  upload or the polling at once, so no retry runs beside a first attempt.
- Neither provider logs anything, and errors name only an HTTP status, never
  what was said.

**How normalize uses them** (rulebook `normalize@2`; entries processed under
`normalize@1` are read exactly as before):

- A service that takes whole files gets the seekable audio copy in one request.
  whisper-1 is still cut into chunks.
- The transcript is built from the service's own words, joined by spaces, with a
  blank line wherever the service starts a paragraph, so moments can split there.
  Recording times are kept every eight words, never across a paragraph, from the
  words' exact times.
- A word whose confidence is below its vendor's threshold is flagged for you to
  check; flagged neighbours in one paragraph become one span, with its exact
  characters, "hard to hear" and the lowest confidence in it. Thresholds
  (`speech_word_min_confidence` in `rulebooks/normalize/v2.yml`): AssemblyAI
  0.4 (its low-confidence guide's value; "0.5 or less is a good start"),
  Deepgram 0.65 (its confidence page: "a threshold around 0.65 works well as an
  error detector"), anything else 0.5. Vendors score differently, so one
  number for both would be wrong for one of them. whisper-1 still flags whole
  segments below 0.5.

**Comparing them on your own recordings.** `npm run speech:compare` sends one
recording through each service (`--providers`, default
`assemblyai,deepgram,openai`; a service without its key is listed as not
configured) and changes no entry:

```sh
npm run speech:compare -- --file ~/walks/2026-11-20.m4a
npm run speech:compare -- --file walk.m4a --reference walk-corrected.txt   # plain text you corrected by hand
npm run speech:compare -- --input 42                                       # a stored recording (needs the database)
```

It writes `compare.json` and `compare.txt` to a new folder under
`apps/api/tmp/speech-compare/` (ignored by git; `--out` for elsewhere): per
service the text, word count, flagged words and their confidence, time taken,
audio seconds and cost, and every place where two services heard different
words. With `--reference` it adds each service's word error rate (case and
punctuation aside) and how many flagged words were in fact wrong, and how many
wrong words were flagged. The reference must cover the same audio; to correct
only a few minutes, cut the recording first (`ffmpeg -i walk.m4a -t 300 -c copy
walk-5min.m4a`). Each run costs what the services charge for that audio.

**Before sending real recordings.** What the vendors' docs said on 2026-11-29:

- **AssemblyAI** may use files for model training (after automated redaction)
  unless the account has opted out, has signed a BAA, or uses its EU servers.
  The opt-out is an account setting, not a request option: on a **paid** plan,
  an Owner or Admin turns on *Opt Out of Data Sharing for Model Improvement
  Program* on the dashboard's **Data Controls** page, at no cost. "Free users do
  not have the ability to opt out." It applies only to requests made after it
  is switched on. Without a time-to-live, uploads are kept 24 to 48 hours and
  transcripts 30 days; this app deletes each transcript (and its upload) as soon
  as it is read. The same Data Controls page can set a time-to-live (1 hour at
  the least) as a backstop. Zero data retention is offered for AssemblyAI's
  streaming and sync products, not for the asynchronous API used here. For EU
  processing set `SECOND_SELF_ASSEMBLYAI_BASE_URL=https://api.eu.assemblyai.com`
  (with a key made there; not tried).
- **Deepgram** by default keeps request audio and transcripts "to improve our
  models". With `mip_opt_out=true`, which this app always sends, they are
  "retained only for the duration needed to process the request"; request
  metadata and usage logs (no audio or text) stay for 90 days. You can check a
  request in the Deepgram Console under Usage > Logs, where an opted-out request
  shows `mip_opt_out` as true. The global endpoint promises no region. The API
  reference says to check "pricing impacts" of the opt-out; the pricing page
  says nothing about it, so look at your first invoice.

## The inbox, and what comes of it

The pipeline proposes; nothing becomes a task, a schedule item or a reminder
until it is accepted. Routes and shapes are in `packages/shared/src/phase2.ts`.

- **Accept** makes the thing (`tasks`, `events`, `reminders`, for a goal a
  `core_memories` row with its first step as a task, for a track offer a
  `tracks` row), each pointing back at its
  suggestion. Accepting with `changes` is an edit: only the fields that really
  differ are kept in `decision`. `POST /api/suggestions/accept` takes a whole
  plan in one call, all or none.
- **Dismiss**, **answer** (questions and check-ins) and **reopen** complete the
  set. Every decision stays on the suggestion beside its `rule_version`.
- **Reopen** is undo: back to pending, and what accepting made is put aside,
  not deleted (an open task dropped, a planned item skipped, a live reminder
  cancelled, a goal and its goal track archived, a track offer's track
  archived). An answer cannot be reopened (`409 not_reversible`).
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

## Tracks

Things the owner keeps track of over time. Routes and shapes are in
`packages/shared/src/tracks.ts`; the stats are in `src/domain/tracks.ts`. Days
are days in the owner's time zone and weeks start on Monday. Every count is
worked out on read from the marked days (`track_days`, one row per marked day).

- Shapes: `daily` (kept when marked; with `target_per_day` + `unit`, kept once
  the day's amount reaches the target), `avoid` (every day from `started_on` is
  kept unless marked slipped), `weekly` (`days_of_week`, ISO 1 Monday .. 7
  Sunday, or `times_per_week` 1 to 7, exactly one; a daily count as for daily),
  `goal` (optional `target_date`, `target_value` + `unit`, and steps: ordinary
  tasks with `tasks.track_id`). The shape rules are one function in the shared
  package, checked again by the database (`tracks_shape`, `tracks_unit`).
- `GET /api/tracks?status` (default active and paused; one status or `all`)
  gives groups and tracks with stats. `POST /api/tracks` makes one, starting
  today unless `started_on` says otherwise. `GET /api/tracks/:id?from&to` adds
  the marked days in the range (default the last 35) and a goal's steps.
  `PATCH /api/tracks/:id` changes the title, notes, group, `nudge_time` (see
  Track nudges below), `cue`, the start day, the shape's fields and the
  status; the kind stays. There is no delete: archive with `status: "archived"`.
- `cue` is the owner's own words for when they will do it, or on an avoid track
  what they do instead: at most 200 characters, blank or null clears it, a goal
  has none. Nothing suggests or fills it in.
- `PUT /api/tracks/:id/days/:day` with `{ state, amount?, note? }` marks a day:
  avoid takes `slipped`, daily and weekly `kept` (a counted track an amount, or
  `kept` alone for the full target), a goal an amount. What is not sent stays
  as it was, so a note alone keeps the mark (and can stand on its own); an
  explicit `state: null` clears the mark, and the day's row goes once mark,
  amount and note are all empty. A day after today or before the start is refused.
- The start (`started_on`) is from 2000-01-01 on and at most 366 days after
  today; `PATCH` may move it, but not past a marked day. Turning the daily
  count on converts kept days to the target's amount; turning it off makes
  days that reached the old target kept and keeps other amounts as partials.
  Marks made here have source `you`; `entry` and `moment_id` are for later.
- `POST /api/tracks/:id/steps` adds a step to a goal; done and edits go through
  `/api/tasks`, which also take a `track_id` (a goal track's only).
- Groups are labels: `GET`/`POST /api/track-groups`, `PATCH` and `DELETE
  /api/track-groups/:id`. Deleting one ungroups its tracks.
- Stats: daily has the current streak (today unmarked never breaks it), best
  streak, kept in the last 30 days and the last 14 days; avoid has the current
  run, days since the last slip, best run and slips in the last 30; weekly has
  this week's count against the plan, whether today is planned, and a streak in
  planned days or in whole weeks that reached the count (the week in progress
  never breaks it); goal has steps done of steps that count (dropped ones do
  not), the next open step, the value total and days left. A track that is not
  active is never `due_today`.
- Accepting a goal in the inbox also makes a goal track (started on the
  entry's day) linked to the suggestion and the core memory, and its first step
  is a task on it. Reopening archives the track (remembering its status) and
  drops the first step; steps the owner added stay open on the track, since
  they are the owner's tasks. Accepting again brings the same track back with
  the status it had; one the owner archived before the undo stays archived.
- Entries tick tracks (`propose@4`, params `track_matching`, `track_match_days_back` (7), `done_checks`):
  the evening match also lists active daily, weekly and avoid tracks (`track:<id>`, never a goal)
  and each thing done with its day; the model answers with `DONE_MATCH_SCHEMA_WITH_TRACKS`
  (adds `amount` and `state`). A certain match ticks that day as `track_days.source = 'entry'`
  pointing at the moment, only on an unmarked day from the track's start to today and within
  `track_match_days_back` of the entry; a counted track only with an amount said. Probable
  matches, counted tracks without an amount and a slip said on an avoid track become `done_check`
  suggestions. `GET /api/entries/:id/changes` lists what an entry ticked (from
  `evening_match.matched` and `track_ticks` in its runs) and its waiting checks;
  `POST /api/entries/:id/changes/undo` takes one back (409 once changed by hand). Under
  `propose@1..3` none of this runs and the request is as before.
- Track offers (`propose@3`, from what `extract@3` records about an
  intention in `details.recurrence`): a plan, need, wish or promise of normal
  strength or more said to be done every day, on set days, or a number of
  times a week, or to be stopped, becomes a suggestion of kind `track`
  ("Want to start tracking this?") and not a task, reminder or schedule item.
  Its proposal is `title`, `track_kind` (`daily`, `weekly`, `avoid`),
  `days_of_week` or `times_per_week`, `nudge_time` (the time said, or the
  part of the day's hour from `part_of_day_times`; never for a stop),
  `group_id` and `started_on` (the entry's day). It is not offered when an
  active or paused track's title is alike (its own title, or the title of the
  track an accepted offer made), the same offer is waiting (from an entry not
  archived) or was decided within `duplicate_window_days`, or something alike
  was already accepted from the same entry. A stop said with a one-off day
  ("tomorrow I need to stop by the bank") is not a stop; a habit said with a
  day still ahead ("every day starting tomorrow") starts that day, and one
  with a past day or its own weekday ("every Monday") starts on the entry's
  day. In one entry, offers are only compared with other offers, and
  tasks never with offers. Accepting (with changes to the title, shape, days,
  group or nudge; the shape is checked on the proposal with the changes, by
  the same rules) makes the track through `createTrack`, as `POST /api/tracks`
  does, linked by `suggestion_id`, and `result.track_id` points at it (also
  while it waits again after an undo). Undo puts the track aside; accepting
  again brings the same track back, applies a new title, group or nudge as
  `PATCH` would, and refuses a new shape (422): the decision kept is what the
  track then is. A forced re-run withdraws waiting offers under any propose
  version. A rulebook version only applies to entries read
  after it is active, or read again (`pipeline:rerun`, a correction, Try
  again): old entries are not offered anything on their own.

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

Track nudges go out from the same job (`fireTrackNudges`). A `daily` or
`weekly` track with a `nudge_time` gets one notification at that time in the
owner's zone, on a day it is due (`stats.due_today`: every day for daily; a
planned day, or while the week's count is not reached, for weekly) and not yet
kept. Avoid tracks and goals are never nudged, nor paused, done or archived
tracks, nor a track before its start. `tracks.nudged_on` holds the day of the
last nudge, so a day gets at most one. A nudge is sent only within the hour
after its time (`TRACK_NUDGE_WINDOW_MINUTES`), and that hour may cross
midnight: a 23:30 nudge missed at 23:30 still goes at 00:15, as the nudge of
the day it was due, and not if that day was kept meanwhile. A nudge whose time
came before `tracks.nudge_set_at` (when the track was made with a time, or the
time last changed) is not sent, so a time set to one already past waits for the
next due day. The message is `{ "track_id", "title", "url":
"/tracks/<id>" }`, the title being the track's own; it opens the
track's page. A track with a `cue` sends it as `"body"`, shown under the title.

A reminder becomes `sent` on time whether or not any device could be reached.
Delivery goes through one interface (`src/notify`) with a channel per kind of
device, registered through `POST /api/devices`:

- `web`: the browser's `PushSubscription` as a JSON string. Sent with web push,
  encrypted for that browser, signed with the VAPID key. The service worker
  receives `{ "reminder_id": 12, "title": "…" }`.
- `ios`: the APNs device token. Sent to Apple over HTTP/2 with a token signed by
  the team's key: `{ "aps": { "alert": "<title>", "sound": "default" }, "body": { "reminder_id": 12 } }`
  (a track nudge: `"body": { "track_id": 3, "url": "/tracks/3" }`, and with a cue
  `"alert": { "title", "body" }`). The ids
  sit under `body` because expo-notifications gives the app only
  `userInfo["body"]` as a remote notification's data.

The payload is the reminder's or track's id and its title (and a track's cue and page),
nothing else. A device the push
service says is gone is forgotten, and setting up a new authenticator app
forgets them all ([above](#a-lost-phone)). `GET /api/push` says which channels the
server has credentials for.

## Export

`GET /api/export` streams a zip of everything, one entry at a time, so memory
stays bounded however large the journal grows. All its reads run in one
read-only, repeatable-read transaction, so the zip is the journal as it was
when the export began, even if entries are added or processed meanwhile; it
holds one database connection until the download ends.

- `entries/<date>-entry-<id>/`: each original file (`01-audio.m4a`,
  `02-text.txt`, ...), `transcript.txt` (the entry as it reads now), and
  `entry.json`: the entry with its inputs, every transcript version, every
  moment (inactive ones too) and every pipeline run with its full input and
  output.
- `journal.json`, written last and streamed: `exported_at`, `entries` (each
  entry's small record with `folder` and `details`, the path of its
  `entry.json`), `rulebooks`, and every row of `entities` (without the
  embedding), `mentions`, `extracted_items`, `links`, `suggestions`, `tasks`,
  `events`, `reminders`, `core_memories`, `evidence`, `level_changes`,
  `track_groups`, `tracks`, `track_days`, `letters` (the text of sealed ones
  too, because an export is complete), `chapters` and `decisions`.

## Importing an old journal

`/api/imports` takes a Day One or Apple Journal export zip: upload, scan, save, and, only when asked, read with AI under a dollar limit. How it works: `docs/how-it-works/06-import.md`. It has no settings of its own; the limit sits inside `AI_MONTHLY_LIMIT_USD`. HEIC photos need `heif-convert` (`libheif-examples` in the Dockerfile; on Ubuntu also `libheif-plugin-libde265`); without it the original is kept and served as it is.

## Backups

Every night (`BACKUP_CRON`, default 03:17 UTC) the `backup.nightly` job copies
the journal to a bucket the owner controls: any S3-compatible store; the owner
uses Cloudflare R2. Everything is encrypted on the server with
[age](https://age-encryption.org) to the owner's **public** key before it
leaves, so the server can make backups but never read them, and neither can
the bucket's provider. Only the identity file on the owner's Mac opens them.

What goes to the bucket:

- `db/<time>.dump.age`: a full `pg_dump` of the database in its custom format
  (compressed; `pg_restore` can bring back all of it or single tables). Every
  table: entries, inputs and their text, every transcript version, moments,
  people, tasks, reminders, core memories, pipeline runs, the account (its
  password hash and encrypted second-factor secret), and the job queue.
- `db/<time>.ok`: written only after `pg_dump` exited cleanly and the dump is
  whole in the bucket. A dump without it (a run that died part-way) is never
  restored, and is deleted once a day old.
- `files/<key>.age`: every stored original file (recordings, photographed
  pages, film, audio tracks), each uploaded once. Files never change, so a file
  already in the bucket is done for good: `backup_files` remembers it (per
  endpoint and bucket), written only once the object is whole and the bytes
  read matched the file's record. Each run lists the bucket first, and a file
  whose object has gone is uploaded again. Files are never deleted from the
  bucket. A file whose upload has not fully landed waits for a later night.

Dumps marked complete and older than `BACKUP_KEEP_DAYS` (30) are deleted after
each run that made a whole dump, except the newest dump of a run where every
file also went up, which is kept however old.

Not backed up: the server's settings and keys (they live in Render's
dashboard; keep `SECRET_KEY_BASE` in the password manager, since a restored
journal needs it for the second factor), and anything in the app's offline
outbox on a phone that has not been sent yet.

**How a run goes.** The dump and each file are streamed through age into the
bucket with the AWS SDK's multipart uploader, one 8 MB part at a time, so
nothing is held in memory or written to disk (a 1 GB file went up with the
process peaking at 177 MB resident). Each run is recorded in `backup_runs`:

- *succeeded*: the dump and every file are in the bucket.
- *partial*: the dump is whole, but some files could not go (the bucket
  refused them, or a file's bytes did not match its record). Each is named by
  its storage key (a random id, nothing from the journal) and tried again the
  next night. Ten failures in a row fail the run instead.
- *failed*: no whole dump (`pg_dump` failed, the bucket refused it, or the run
  was stopped). A dump it did not finish is removed. The job queue retries it;
  files already uploaded stay recorded, so a retry carries on from there.

Nothing waits forever: the bucket client gives up on a connection after 30
seconds, a silent socket after 2 minutes and any one request after 10;
`pg_dump` waits at most 5 minutes for a table another session holds; a run
stops itself after 11 hours (the job's limit is 12), and also when the job
queue gives up on it or its database connection is lost. Only one run works at
a time.

Settings shows one line: "Last backup: Dec 2, 3:17 AM", or that it failed or
left files out, with the last good one. It warns ("None has worked for over 48
hours") when no whole dump has been made for 48 hours, or when backups are on
and no run has happened at all while the server has been up that long.

`pg_dump` must be at least as new as the database server: the Docker image
installs PostgreSQL 17's client from PostgreSQL's own apt repository. It is
given the same server, port, user and database node-pg uses, and TLS the way
node-pg does it: a URL with `sslmode=require` (or `prefer`, `verify-ca`)
checks the server's certificate against the system's CAs (libpq's
`sslrootcert=system`, PostgreSQL 16 and later), `no-verify` encrypts without
the check, and no `sslmode` means no TLS. Render's internal `DATABASE_URL`
has none, as the server itself uses it.

**What the bucket token can do.** The server's token can write, overwrite and
delete objects in the bucket, so anyone who took it from the server could
delete the backups, or put objects of their own in their place. age keeps the
backups private, but it does not prove who made them: the recipient is a
public key, so anyone can encrypt something to it. Protect the bucket with R2
bucket lock rules, which refuse deletes and overwrites even to a token
allowed to make them (a refused request gets HTTP 409
`ObjectLockedByBucketPolicy`; the server logs it and carries on):

- prefix `files/`: retain indefinitely (files are never meant to go);
- prefix `db/`: retain for the keep window (30 days, as `BACKUP_KEEP_DAYS`).
  The server's own pruning then succeeds for dumps past the window and is
  refused, harmlessly, inside it.

Add them in the Cloudflare dashboard (R2 object storage > the bucket >
Settings > Bucket lock rules > Add rule), or with
`npx wrangler r2 bucket lock add <bucket> ...`. A lock on `files/` also means
an object that went bad cannot be replaced; such a file would show as left out
each night. A bucket with lock rules cannot be emptied or deleted until the
rules are removed. Optionally, an object lifecycle rule (the bucket's Settings
> Object lifecycle rules) can expire `db/` after, say, 35 days, as a second
line behind the server's pruning; a lock wins over a lifecycle rule. These
menus follow Cloudflare's R2 docs as of December 2026; check the names there.

**Setting it up on R2:**

1. In the Cloudflare dashboard, R2 object storage: Create bucket, e.g.
   `second-self-backups`. Leave public access off. Add the two lock rules
   above.
2. R2 > Overview > API Tokens (Manage): create an API token with the
   **Object Read & Write** permission, applied to **that bucket only**. Copy
   the Access Key ID and Secret Access Key (the secret is shown once) and the
   S3 endpoint, `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, shown with the
   token and on the R2 overview page.
3. On the Mac: `brew install age`, then
   `age-keygen -o ~/second-self-backup-identity.txt`. It prints the public key
   (`age1...`). The file is the private identity: keep it off the server, put a
   copy in the password manager (and one offline), because without it no
   backup can ever be opened.
4. In Render, the service's Environment tab, add by hand:
   `BACKUP_S3_ENDPOINT` (the endpoint), `BACKUP_S3_BUCKET`,
   `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, and
   `BACKUP_AGE_RECIPIENT` (the `age1...` public key). Never the identity file.
   Leave `BACKUP_S3_REGION` blank (`auto`). Save, and redeploy.
5. To check at once instead of waiting for the night: the service's Shell,
   `node apps/api/dist/backup-now.js`. Settings then shows the time.

**Cost.** R2's free tier covers 10 GB-month of storage and a million writes
a month; past that, $0.015 per GB-month, and reading it back (egress) is free.
The journal's 10 GB disk plus 30 nightly dumps fits in or near the free tier
while the journal is small; each new night adds only new files and one dump.

**Restoring.** On the Mac, with PostgreSQL (with pgvector) whose `pg_restore`
is version 17 or newer, and the repository checked out. Type the secret at the
prompt (`read -s` keeps it off the screen and out of the shell's history):

```sh
export BACKUP_S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
export BACKUP_S3_BUCKET=second-self-backups
read -s BACKUP_S3_ACCESS_KEY_ID && export BACKUP_S3_ACCESS_KEY_ID
read -s BACKUP_S3_SECRET_ACCESS_KEY && export BACKUP_S3_SECRET_ACCESS_KEY
createdb second_self_restored             # a new, empty database
npm run backup:restore -- --identity ~/second-self-backup-identity.txt \
  --to-database postgres:///second_self_restored --to-storage ~/second-self-restored-storage
```

It takes the newest dump marked complete (or `--dump db/<time>.dump.age`),
restores it into the database, which must be empty (it refuses any other, so it
can never write over a journal), then writes into the storage folder, in the
layout `STORAGE_ROOT` expects, every file the restored database lists, each
checked against its record (length and checksum). Files in the bucket that the
restored database does not know (uploaded after that dump) are left out. If any
file is missing or does not match, the command names every one and exits with
an error; once that is put right, run it again with `--files-only` (same
options): it skips the database and restores the files still missing, leaving
those already there. `--pg-restore <path>` picks a `pg_restore` (e.g.
Homebrew's `/opt/homebrew/opt/postgresql@17/bin/pg_restore`). A Postgres on
another port (the Mac's is on 5433) is reached through `PGPORT` as usual, and
both the emptiness check and `pg_restore` use it. Then point a server at both
(`DATABASE_URL`, `STORAGE_ROOT`) with the same `SECRET_KEY_BASE` as before. To
bring it back to Render: create a new database there and restore into it from
a machine that can reach it, or `pg_restore` the decrypted dump by hand.

## Production on Render

`render.yaml` at the repository root is a Render Blueprint for the whole app:

- `second-self`: one Docker web service built from the root `Dockerfile`. It is
  the API, the job worker (in the same process) and the web app it serves.
  Plan `0.5c-512mb` (0.5 CPU, 512 MB), region Oregon, health check `/up`.
- A 10 GB persistent disk at `/var/data`; uploaded files go to
  `STORAGE_ROOT=/var/data/storage` (local storage driver).
- `second-self-db`: Render Postgres 17, plan `0.1c-256mb`, reachable only over
  Render's private network (`ipAllowList: []`). `DATABASE_URL` is its internal
  connection string.

**Creating it.** In the Render dashboard: New > Blueprint, pick this repository
and branch, and Render reads `render.yaml`. It asks for the values marked
`sync: false`; type them in there (never in the repository or in a chat):

| Value | What to enter |
| --- | --- |
| `SECRET_KEY_BASE` | A new random value: run `openssl rand -hex 64` on the Mac, paste the output here, and keep a copy in the password manager. See below. |
| `SECOND_SELF_ANTHROPIC_API_KEY` | The Claude key (language and handwriting). |
| `SECOND_SELF_ANTHROPIC_WORKSPACE_ID` | Only for a key that works for every workspace; else blank. |
| `SECOND_SELF_OPENAI_API_KEY` | OpenAI key (whisper fallback, embeddings without Gemini). |
| `SECOND_SELF_GEMINI_API_KEY` | Blank until billing is on for that Google project: with a key present, embeddings default to Gemini, and on the free tier Google may use what it is sent. |
| `SECOND_SELF_ASSEMBLYAI_API_KEY`, `SECOND_SELF_DEEPGRAM_API_KEY` | The speech services. |
| `AI_SPEECH_TO_TEXT`, `AI_VISION`, `AI_LLM`, `AI_EMBEDDING` | Blank for the defaults that follow from the keys (see [Environment](#environment)). |
| `PUBLIC_URL` | The address the app is reached at, e.g. `https://second-self.onrender.com` or the custom domain. Blank works for the web app (the address is read off the request). |

`sync: false` values are asked for only when the Blueprint is first created. To
add or change one later, edit it under the service's Environment tab; a new one
added to `render.yaml` later must also be added there by hand. Other settings in
[Environment](#environment) (`VAPID_*`, `APNS_*`, `AI_LLM_*` per pass) go there too.

**Never change, delete or regenerate `SECRET_KEY_BASE`**: it is also the key the
second-factor secret is encrypted with (`ENCRYPTION_KEY` defaults to it), so
after a new value neither the authenticator app nor a recovery code signs in,
and media links and uploads under way stop working. The way back in is the
password and a recovery code through "Lost your phone?" ([above](#a-lost-phone)).
It is `sync: false` rather than generated by Render on purpose: Render generates
a value whenever the variable is missing, so a deleted one would come back as a
different value on the next Blueprint sync, silently. If it is ever lost from
the dashboard, put the saved copy back.

`SETUP_TOKEN` is generated by Render. Read it in the Environment tab to create
the account. It matters only until the account exists (setup is closed after
that), so a regenerated one does no harm.

**Deploys follow main.** `autoDeployTrigger: checksPass`: a push or merge to
main deploys once its GitHub checks (`.github/workflows/checks.yml`) pass. Every
deploy is a short outage (see below). Manual Deploy > Deploy latest commit in
the dashboard still works. A change to `render.yaml` itself is applied from the Blueprint's page
(Manual Sync).

**Each deploy** builds the image (the web app and the API are both built inside
it; nothing is read from a local `dist/`), then runs `preDeployCommand`,
`node apps/api/dist/migrate.js` (migrations, then rulebooks), then starts the
new version. A failed migration stops the deploy and the running version keeps
serving. The pre-deploy step cannot see the disk, and does not need to.
`MIGRATE_ON_BOOT` is not set.

The first migration runs `CREATE EXTENSION IF NOT EXISTS vector`; Render Postgres
supports pgvector. If that migration fails with "permission denied to create
extension", create it once by hand. The database accepts no outside connections
(`ipAllowList: []`), and the dashboard's PSQL command connects from outside, so:

1. On the database's Networking (access control) settings, add your own
   address (`curl -s https://checkip.amazonaws.com` prints it) as `x.x.x.x/32`.
2. Run the PSQL command from the database's Info page and enter
   `CREATE EXTENSION vector;`.
3. Remove the address again, so the list is empty, then redeploy.

**Behind Render's proxy.** Render terminates TLS and forwards plain HTTP with
`X-Forwarded-Proto`. Fastify trusts the forwarded scheme and host from the
proxies (`trustProxy` in `src/http/app.ts`), so `https` requests are
recognised, plain ones are redirected, and cookies are `Secure`. `FORCE_SSL`
must stay unset there.

The caller's address comes from `X-Forwarded-For`, counted from the right:
each proxy appends the address it saw, and the entries a caller writes itself
stay to the left of them, so they are never taken. `TRUSTED_PROXY_HOPS` says how
many proxies there are (the one that connects to the server counting as the
first); default 3 in production and 0 elsewhere (no proxy: the header is
ignored). Every web service's traffic goes through Cloudflare and then Render's
load balancers ([Render on DDoS](https://render.com/articles/how-render-handles-ddos-attacks));
Render does not publish how many, and 3 is what others have measured on Render
([community thread](https://community.render.com/t/what-number-of-proxies-sit-in-front-of-an-express-app-deployed-on-render/35981)).
**Not yet checked on this service.** If it is wrong: too high, and a caller who
writes `X-Forwarded-For` can choose its own address (the limit on failures from
everywhere still holds); too low, and everyone shares a proxy's address, so the
per-address limit becomes one limit for everyone and others' guessing can hold
the owner off for five minutes at a time. Too high is the safer mistake.

Sign-in is limited in two ways (`src/auth/throttle.ts`): 8 attempts in 5
minutes per address, right or wrong (an IPv6 address counts by its /64, and
IPv4 written as IPv6 as the IPv4 address); and, from everywhere together, once 30
sign-ins have failed in 15 minutes, every failure gets the same `429 guarded`
reply (the password alone is never confirmed then), while the right password
and code together still sign in. The app asks for both at once when it sees
`guarded`. So no one else's guessing keeps the owner out. A caller who has the password gets
10 wrong app codes in 15 minutes, from everywhere together; then app codes stop
working until the count falls, and a recovery code still signs in. Each attempt is
counted before its check and taken back if it succeeds, so attempts made at
once cannot all slip in under the limit, and a check takes the same work
whichever secret was wrong, so its timing says no more than its reply.
Changing the password, making new recovery codes and signing other devices
out count the same way, and since they need a session already, they also stop
outright (429) after 10 failures in 15 minutes from one session or from all
sessions together. Setup keeps 10 per address in
5 minutes and 30 from everywhere in 15. The counters live in the process, keep
at most 10,000 addresses each, and forget an address once its window passes.

**The container** keeps the repository's layout under `/app` (`apiRoot()` finds
`migrations/`, `rulebooks/` and `config/` next to `apps/api/dist`) and has
`ffmpeg` and `ffprobe`. Its entrypoint (`docker/entrypoint.sh`) starts as root
only to create `STORAGE_ROOT` on the mounted disk and give all of it to the
`node` user, then runs the server as `node`. The dashboard's Shell, and a Docker
Command if one were set in the service settings (leave it empty), run as root;
files they write in storage are handed back to `node` at the next start. To try
the image locally, with a throwaway disk folder outside the repository:

```sh
docker build -t second-self .
docker run --rm -p 3000:3000 -v "$HOME/second-self-docker-disk:/var/data" \
  -e DATABASE_URL=postgresql://user:pass@host.docker.internal:5432/throwaway \
  -e SECRET_KEY_BASE=local-only-0123456789abcdef0123456789abcdef \
  -e SETUP_TOKEN=let-me-in -e FORCE_SSL=false -e MIGRATE_ON_BOOT=true second-self
```

**One instance only.** A service with a disk cannot scale out, and deploys are
not zero-downtime: Render stops the running instance before starting the new
one, so each deploy is a short outage. Jobs are in Postgres, so the new
version picks up what is queued; an upload in flight at that moment fails and
has to be sent again (not yet tried on Render).

**Backups.**
- Postgres: point-in-time recovery on paid database plans (3 days on a Hobby
  workspace, 7 on Pro). Restore from the database's Recovery page into a new
  instance, check it, then point `DATABASE_URL` at it. Logical exports
  (Recovery > Create export) are kept 7 days; download them to keep longer.
- Disk: Render snapshots it once every 24 hours and keeps each snapshot 7 days.
  Restoring a snapshot replaces the whole disk.
- Neither is a copy outside Render. The nightly [backups](#backups) to the
  owner's own bucket are, once set up; the app's export (`GET /api/export`) is
  another.

**Logs.** The server logs only the method, route pattern, status and time of a
request, never its URL, body or any journal text. On a Pro workspace Render
also writes its own request log, with each request's URL; `GET /api/search`
carries the search words in its query string, so those would appear there.

## Coming from the Rails app

`npm run migrate` adopts a database the Rails app built, in place: domain tables
keep their names and data, timestamps become `timestamptz`, Active Storage's
tables fold into `files` with every key kept, and Solid Queue's tables go. Local
media stays where it is: point `STORAGE_ROOT` at the old `storage` directory (or
move it to `apps/api/storage`). The second-factor secret Rails encrypted cannot
be read here, so an account created under Rails cannot sign in until its
second factor is set up again.
