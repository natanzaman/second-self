# Whole-app review by Fable 5.2, 2026-12-23

Four Fable reviewers read the repository by area (server auth/http/db, pipeline/domain, app screens, app state). 42 findings, all from static reading. The app-side ones were fixed on `claude/project-thread-xbl8h3` by five Opus 5.6 implementers; the server ones went to the Opus review thread.

## App side: fixed

Outbox and recorder (every one has a test that failed first, `apps/app/test/outbox-fixes.test.ts`, `outbox-recovery.test.ts`):
- data-loss: a second tab cut a running web recording short and the rest was lost. Web Lock per recording; other tabs skip it.
- data-loss: a failed chunk write (full disk) was swallowed and a file with a hole, or nothing, was sent and removed. The recorder now stops at the first failed write and the item shows as failed; IndexedDB writes settle on the transaction.
- data-loss (phone, trigger unconfirmed): a file iOS would not let us read yet counted as "nothing captured" and was deleted. Listed but unreadable now waits.
- one item the server answered 500 for blocked every later capture. The loop stops only when offline or signed out.
- no timeouts: `api()` gives up after 30 s, a web upload after 60 s without progress.
- an item removed or discarded during its upload was still posted.
- a 2xx reply without an entry id removed the item; it now waits.
- microphone left live when listing the item failed; sign-out while offline left the signed-in marker.

Screens:
- Talk and Film: leaving while the microphone or camera starts left it recording with no UI and Capture stuck busy.
- Capture and Today kept the day they were first shown (entries after midnight filed under yesterday; imports too). Pure parts tested in `capture-fixes.test.ts`.
- Entry: a failed "Save correction" closed the editor and lost the text; a failed archive navigated away; Add note could double-send; "Earlier versions" went blank after a correction; a late poll could show old text.
- Today and Track: a late answer showed another day's plan or another month's days; Add step could double-send; quote cut with no space (`today-fixes.test.ts`).
- Timeline: a refresh cut the list back to 100 and could drop a page just loaded (`entry-fixes.test.ts`).
- "From what you just said" sheet: a second capture stopped the watch on the first; VoiceOver saw the whole sheet as one "Close" element; two quick answers reverted the first (`entryChanges.test.ts`).
- Write: double save made two entries; the last 400 ms of a draft was lost on leaving; import errors were swallowed.
- Suggestion links and "Drop this task" ignored busy; Inbox decisions went blank on return and read "None yet." on a failure; Account security said "No connection." while loading; the merge-search problem line never cleared.
- Touch targets: `Choices`, `Disclosure`, `Chip`, round buttons, step checkbox and day cells widened with `hitSlop` (iOS only, see F-2026-12-23-5).
- Service worker (found by the Opus review, confirmed here): the offline page never updated; a 502 to 504 during a deploy now opens the kept app.

## App side: not fixed

See OI-20, OI-21 and OI-23. Also: text left half-typed in a Today form overnight is closed when the page moves to the new day; a refused file PUT (4xx) stays waiting and is retried every 30 s.

## Not verified

Component fixes have no rendering tests (the app has no rendering library); only the pure parts are unit tested. Nothing ran in a browser or on a phone: the cloud container had no pgvector, so `npm test` for the API and the e2e checks could not run there. App unit tests, typecheck and build ran.


## Server side (for the Opus thread): serious

1. **contract-breaking: paid model calls whose cost never reaches `pipeline_runs`, so the monthly budget undercounts.**
   - (a) `ai/providers/claude.ts:95-98` (and `openai.ts:130-136`): `parse` throws on refusal, `max_tokens` or bad JSON before `accounting` runs; `ai/metering.ts:46-47` only counts calls that return. A failed-but-billed call is recorded with `cost_usd` null and each retry pays again unrecorded.
   - (b) `pipeline/pass.ts:73`: the success path reads `outcome.cost_usd` only, never the meter. `pipeline/segment.ts:84-92`: model answered, `validate` throws, rules fallback returns no cost/provider/model; the run is `succeeded` with all three null.
   - (c) Embedding calls never added: `pipeline/resolve.ts:362`, `pipeline/connect.ts:110` and `:211`.
   - Fix: `recordRun` takes cost from the meter on success too; providers compute accounting before `parse` and attach it to the thrown `AiError`; `metered` pushes that cost before rethrowing.
2. **data-loss (latent, S3 driver only): a presigned PUT can overwrite a raw file after it belongs to an input.** `storage/s3.ts:37-48` is valid an hour and has no equivalent of the local driver's `asset_id !== null` 409 (`http/routes/uploads.ts:56-60`). The app sends no checksum. Fix: sign `IfNoneMatch: "*"` (check R2 support). Production looks to be on local disk, unconfirmed.
3. **bug: one upload can be attached to two inputs, leaving the first with no file.** `domain/entries.ts:78` updates `files` with no `asset_id IS NULL` guard; `domain/files.ts:50-51` checks without a lock. `POST /api/entries` with the same `signed_id` twice in `inputs` reproduces it deterministically. Fix: add `.where("asset_id", "is", null)` and fail when no row changes.
4. **bug: the nightly backup says succeeded while an attached raw file is missing from storage.** `backup/index.ts:270-274` counts a missing or short object as "not landed yet" even when `asset_id` is set. Restore treats the same case as a problem (`restore.ts:106`). Fix: attached and missing counts as `files_failed`, run is `partial`.
5. **bug: a new chain's first job can run before the chain commits, exit quietly, and leave the entry "processing" with no job.** `pipeline/chain.ts:50-52` sends inside the open transaction; the comment claims the job waits on the entry lock but `startChain` never takes it and `chainState` (`chain.ts:60`) is a plain SELECT. `pipeline/index.ts:281` returns on mismatch. Rare, silent, no sweeper. Fix: `FOR SHARE` in `chainState`, or hold the advisory lock across `startChain`.
6. **bug: re-reading an entry withdraws the pending check-in of an accepted reminder, leaving the reminder dead in "converted".** `domain/reminder-engine.ts:79-97` gives the check-in the source `moment_id`; `domain/extraction.ts:306-314` withdraws every pending suggestion on inactive moments with no kind filter (`propose.ts:149` does leave `check_in` out). Fix: filter kinds, or put the reminder back to `sent`.
7. **bug (narrow): the AssemblyAI resume ledger uses part 0 for both a whole-file transcript and chunk 0.** `pipeline/normalize.ts:87` and `:103`. Switching mode on a reprocess within 24 h of a transient failure duplicates or truncates the new transcript version. Fix: whole-file gets its own part (for example -1).

## Server side: minor

8. `http/routes/uploads.ts:57-84`: `asset_id` check and `rename` not atomic; two PUTs with one token can rename over an attached original.
9. `http/routes/entries.ts:41` and every `:id` route there use `Number()` not `idParam`: a 20-digit id gives 500, `1e2` and `0x10` alias real ids. Same at the timeline cursor `domain/entries.ts:229`.
10. `http/routes/entries.ts:37`: `archived: !!archived`, so `?archived=false` lists archived entries.
11. `http/routes/uploads.ts:49-51` (unconfirmed): the stream parser may bypass Fastify's `bodyLimit`, so a chunked PUT of any size is written before the size check.
12. `config.ts:180-183`: any `NODE_ENV` other than production or test runs as development with the public secret. `PORT` and `JOB_CONCURRENCY` unvalidated (`:198`, `:208`).
13. `domain/actions.ts:379-397`: `closeFromJournal` does not call `settleReminders`, so a task the evening match closed keeps nudging.
14. `pipeline/index.ts:299`: a forced pass is dropped from `pipeline_owed` even when `later()` swallowed its failure or a budget pause.
15. `pipeline/index.ts:286-290`: the re-send after a crash rebuilds the next job from the stored payload, losing `failures` and `paused`.
16. `pipeline/pass.ts:46`: no sweeper for `pipeline_runs` left `running` after a crash or deploy.
17. `ai/providers/assemblyai.ts:148-164`: a transcript whose id never reaches the ledger stays at AssemblyAI 30 days, untracked.

## For Natan to decide (challenges a documented choice)

- **The second factor can be brute-forced by someone who already has the password.** `auth/throttle.ts:6-29`: only the per-address limit (8 per 5 minutes) refuses; the 30-failure guard never refuses. Addresses are keyed by IPv6 /64 and one /48 holds 65,536 of those, so about 524,000 guesses per 5 minutes, each matching about 3 in a million. Option that never locks the owner out: once guarded, delay or cap code checks while still taking recovery codes.
- Sessions slide 30 days on every visit and never expire while used (`auth/sessions.ts:52-55`). Looks intended.

## Unconfirmed

- No sweeper found for an entry committed by `createEntry` but never enqueued (crash before `enqueueProcessing`, `http/routes/entries.ts:46-47`).
- `pipeline/normalize.ts:160-163`: a flagged handwriting reading not found verbatim is dropped silently.
- `toLowerCase().indexOf` offset shift (`normalize.ts:162`, `extract.ts:364`) for Turkish "İ" only.
- `pipeline/propose.ts:448-449`: `remind_at.slice(0, 10)` is a UTC day compared with local days.
- `pipeline/index.ts:110-117`: a failed `startChain` over a dead chain id can leave the entry "processing".

## Checked and found sound

Route protection, CSRF, credentials, session storage, token crypto, path handling, logs free of journal text, moments never deleted, acceptance rule (things are created only in `acceptIn`), relative dates, DST handling, UTF-16 offsets, rulebook gating, Deepgram `mip_opt_out`, AssemblyAI delete-after-read, backup and restore otherwise.

Not covered: `db/schema.ts` and most migrations, `memories.ts`, `entities.ts`, `tracks.ts` before line 700, `gemini.ts`, rulebook YAML, pg-boss internals.
