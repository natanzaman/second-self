# Second Self

A private journal you talk, write, photograph or film into. Every entry is kept
exactly as you made it, turned into text in the background, and split into
moments that later phases build a memory core on.

This repository is **phase 1 of the spec: capture**. It has the four ways in,
transcripts you can correct, the timeline, and search, on a schema already shaped
for the memory core.

- `api/` Ruby on Rails JSON API, Postgres with pgvector, background jobs, file storage
- `web/` React web app, installable to the home screen, built into `api/public`
- `e2e/` browser checks that drive the real app

## Run it

You need Ruby 3.3, Node 22, Postgres 16 with the `vector` extension, and ffmpeg.

```sh
bin/dev      # API on :3000 (jobs run inside it), web app on :5173
bin/test     # API tests and web typecheck
bin/build    # build the web app into api/public for production
```

Open http://localhost:5173. The first visit creates the one account: email,
password, then an authenticator-app code as the second factor. Keep the recovery
codes it shows you.

Without any API keys, typed entries work fully: they are split into moments by
rules and searched by words. Voice, film and photographed pages are stored
safely and wait, marked "Needs another try", until a model is configured.

## Models

Every model sits behind one interface (`api/app/services/ai.rb`). The pipeline
asks for a capability; which provider answers is configuration.

| Capability | Used for | Setting | Default |
| --- | --- | --- | --- |
| Speech to text | Voice and film | `AI_SPEECH_TO_TEXT` | `openai:whisper-1` with `OPENAI_API_KEY` |
| Vision | Photographed pages | `AI_VISION` | `claude:claude-opus-5-5` with `ANTHROPIC_API_KEY`, else `openai:gpt-5.5` |
| Language model | Splitting into moments | `AI_LLM` | same as vision; with neither key, rules |
| Embedding | Search by meaning | `AI_EMBEDDING` | `openai:text-embedding-3-small` with `OPENAI_API_KEY` |

Each setting is `provider:model`, or `none`. Claude has no speech-to-text or
embedding endpoint, so those two need another provider. To add one, write a class
in `api/app/services/ai/providers/` and register it in `Ai::PROVIDERS`.

The spec asks for models to be benchmarked on your own entries during phase 1.
The pieces for that are here: swap a setting, re-run a range of entries
(below), and compare the runs. Prices for the cost column live in
`api/config/ai_prices.yml`; a model missing from it records no cost.

## How an entry is processed

1. **Saved first.** The browser writes the capture to its own outbox, uploads the
   file straight to storage, then creates the entry. Only after that is committed
   is any processing queued. A recording is written to the outbox every few
   seconds while it runs, so a killed tab or a dead connection loses nothing.
2. **Normalize.** Audio and video are transcribed with a time kept every few
   words, pages are read by a vision model, typed text is kept as typed. The
   result is appended as a transcript version. Raw files are never rewritten.
3. **Segment.** The transcript is split into moments. Moments are always whole
   runs of sentences, so their offsets into the transcript are exact.
4. **Connect.** Each moment gets an embedding. (Links and counts arrive with
   extraction in phase 2.)

Each pass records a pipeline run with its full input, output, model, cost and
rule version. The entry screen shows them under "What the AI did with this entry".

### Rulebooks

The instructions and parameters for each pass are versioned files in
`api/config/rulebooks/<pass>/v<N>.yml`. A version never changes once used: to
change a rule, add `v2.yml`. The newest version is active after
`bin/rails rulebooks:sync` (also run by `db:prepare`).

Re-run a range of entries under any version and compare the runs:

```sh
cd api
bin/rails pipeline:rerun PASSES=segment,connect FROM=2026-11-01 TO=2026-11-30 SEGMENT_VERSION=2
```

Re-running never buries your own corrections under a new machine reading, and
replaced moments are kept (marked inactive), not deleted.

## Production

One web process (which also runs the jobs), one Postgres database, one private
bucket. `bin/build`, then start `api` with `RAILS_ENV=production`.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres with the `vector` extension available |
| `SECRET_KEY_BASE` | Signs sessions. Keep it stable. |
| `SETUP_TOKEN` | Required to create the account on a deployed instance |
| `AR_ENCRYPTION_PRIMARY_KEY`, `AR_ENCRYPTION_DETERMINISTIC_KEY`, `AR_ENCRYPTION_KEY_DERIVATION_SALT` | Encrypt the second-factor secret. If unset they are derived from `SECRET_KEY_BASE`, so changing that would lock you out. |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` | Any S3-compatible store. Without `S3_BUCKET`, files go to the server's disk. |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `AI_*` | Models, as above |
| `JOBS_IN_PUMA=false` | Run jobs separately with `bin/jobs` instead |

With a bucket, the browser uploads to it directly, so the bucket needs a CORS
rule allowing `PUT` from your app's origin with the `Content-Type`,
`Content-MD5` and `Content-Disposition` headers. Turn on the bucket's
encryption at rest, and use an encrypted Postgres volume: journal text is not
encrypted at the application level, because search needs to read it.

## What is here, against the spec

| Spec | State |
| --- | --- |
| Text, voice, photo and video capture | Built. Tap or hold to talk; several pages per photo entry. |
| Sessions, live or imported, taking more inputs afterwards | Built. Import a file, share one into the installed app, add a note, recording or file later. |
| Saved before processed | Built, including an offline outbox and recovery of interrupted recordings. |
| Entry date separate from upload date | Built. Imports are dated by the file unless you pick a date. |
| Editable transcripts, original kept, re-extraction on correction | Built. Recording times survive a correction. |
| Uncertain words marked | Built. Per word for handwriting; per stretch of speech for audio, which is what the speech model reports. |
| Timeline and search | Built. Search matches words and, with an embedding model, meaning. |
| Passes 1, 2 and the embedding half of 5, with pipeline runs and rulebooks | Built. |
| Login with a second factor, expiring private media links, one-click export | Built. |
| Nothing deleted, only archived | Built for entries, transcripts and moments. |
| Tables for core memories and evidence | Present and empty, so phase 3 adds behaviour, not migrations to capture. |
| Extraction, people, suggestions, tasks, calendar, notifications | Phase 2. Not started. |
| Memory core, assistant, second self | Phases 3 to 5. Not started. |

### Known limits

- Search stems words as English. Entries in other languages are still found by
  exact words and by meaning.
- The embedding column has no fixed dimension, so it has no index and is scanned
  exactly. That is fine for one person's journal for a long time, and leaves the
  embedding model free to change during benchmarking.
- A phone browser may still stop a long recording when the screen locks. The app
  holds a screen wake lock where the browser allows it and saves the recording
  in pieces, so what was captured before the stop is kept. The spec's test for
  this, on your own phone in the first week, still needs doing.
- A file shared into the app arrives without its original date, so it is filed
  under today; change the date on the entry.
