# Capture pipeline

Last verified: 2026-12-24

## What it does
Takes an entry (text, voice, a photographed page, film) from upload to stored text split into moments, without ever losing the entry. Full detail: "Jobs" and "The passes" in `apps/api/README.md`.

## Steps
1. The app uploads the file; the upload is confirmed when the file lands. The entry and its files are stored before any job runs. The entry date is kept apart from the upload date.
2. A new chain id is written on the entry (`entries.pipeline_chain`); the chain is committed only once its first job is queued.
3. `pipeline.normalize` (per input): transcribes audio and video, reads photographed pages, keeps typed text. Low-confidence words are flagged.
4. `pipeline.segment` (per input): splits the transcript into moments (a language model; rules without one).
5. The entry is captured once normalize and segment finish; if either cannot finish, the entry is marked failed.
6. The chain goes on with `pipeline.extract`, `pipeline.resolve`, `pipeline.connect` and `pipeline.propose` per entry (see `02-extraction-and-inbox.md`). These only add to the entry: a failure is recorded in its pipeline run and the pass can be run again.

Between steps the next job starts at once: sending a job notifies the workers (Postgres LISTEN/NOTIFY, `queue.ts`). They also look every 10 seconds in case a notice is missed, or every second when the listener could not start.

## Files involved
- `apps/api/src/pipeline/` (`chain.ts`, `queue.ts`, `pass.ts`, `normalize.ts`, `segment.ts`, `budget.ts`), `apps/api/src/ai/`, `apps/api/src/storage/`, `apps/api/rulebooks/normalize`, `apps/api/rulebooks/segment`.

## Invariants
- One chain works on an entry at a time and the newest request (upload, retry, date change, added input, corrected transcript) wins; an older chain's job stops at its next step.
- Each job holds a per-entry Postgres advisory lock; passes owed by a replaced chain (`entries.pipeline_owed`) carry over; `entries.pipeline_step` makes a job handed out twice do its work once.
- Every pass writes a `pipeline_runs` row (input, output, model, cost, rule version). `AI_MONTHLY_LIMIT_USD` (default 25) caps model spend per month.

## Failure modes
- A provider outage is retried up to five times with a growing delay (each retry may start up to 10 seconds late).
- A job whose worker died is retried within about two minutes (heartbeat); jobs may run an hour, normalize three.
- Lost lock connection: the work stops and the job is retried under a fresh lock. On the last attempt the entry is marked failed, never left "processing".
- Uploads that never became an entry are cleared hourly by `uploads.cleanup`; a fully landed upload is never removed.

## Stuck entries
`src/pipeline/sweep.ts` runs every 15 minutes. An entry saved or processing for over an hour with no unfinished job is marked failed, so "Try again" shows. It never queues or pays for anything.
