# Brief: import a Day One or Apple Journal export

Natan, 2026-12-24: yes to "importing old journals from Day One or Apple Journal". He prefers free over
paid: nothing may be spent on models for an import without his seeing the cost first. Merging to main
deploys, and waits for his word.

Contract: `packages/shared/src/imports.ts` (written). Not a real export was at hand: the formats below
are from public descriptions, so the parsers must be tolerant and say what they left out.

## Decisions
1. **The zip goes to the server** through the existing upload link (`createUpload` gains a private way to
   accept a zip; `/api/uploads` itself still refuses one), so web and iPhone work alike. It is a `files`
   row with no asset. Once every entry is saved (or the import is deleted before saving) the zip object
   and its row go: it is a container, and everything read from it is kept. AGENTS.md's rule that raw files
   are never deleted is about entries' originals: only the import module may drop its own zip.
2. **Saving is free.** `entries.ai_mode`: `full` (default, today's behaviour), `off` (imported), `quiet`
   (imported, then read with AI on request). In `off` the chain runs with no model: typed text becomes
   its transcript, segment splits by rules, the entry settles as ready. Original audio, film and pictures
   stay as they are (`stored`), never sent anywhere. An input the owner adds later (`addition`) is
   transcribed as always, but extract, resolve, connect and propose do not run. This covers every later
   request on the entry too (date change, correction, addition, reprocess).
3. **Reading with AI is a second, separate step** with an estimate per year and a dollar limit he types or
   accepts. `quiet` = transcribe original audio and film, segment by model, extract, resolve, connect
   (embed, links). **Never propose**: a plan from 2019 must not become a suggestion, tick a track or close
   a task. Pictures are never read as handwriting. Summary sheets are not rewritten per entry; when the
   last entry is read, `summarise` runs once over the import's entries (each entity's sheet is then written
   once), under the same limit.
4. **The limit is enforced by feeding**: the import keeps at most 3 entries under way, starts the next only
   if spent + estimate of those under way + estimate of the next <= limit and `budgetStop()` is null, and
   otherwise pauses with the reason. Every chain that settles feeds again; the 15-minute sweep feeds too, so
   a restart cannot strand it. Spent = sum of `pipeline_runs.cost_usd` for this import's entries since they
   turned quiet. A run with unknown price cannot be limited, so reading is not offered then.
5. **Batch jobs give way**: jobs for `off` and `quiet` chains and the import's own jobs carry a lower
   queue priority than an entry just captured.
6. **No duplicates**: `entries.client_uid` is `dayone:<uuid>` or `applejournal:<sha256 of day, text and file
   names>`; an entry already there (archived or not) counts as `already_here` and is left alone.
7. **Dates**: Day One: the calendar day of `creationDate` in the entry's own `timeZone` (else the owner's);
   `occurred_at` is the instant. Apple: the day in the page's header; `occurred_at` null unless a time is given.
   An entry whose day cannot be read is left out with a note, never filed under today.
8. **Undo** archives all the import's entries with one timestamp; redo brings back those with it.
9. **Room**: the production disk is 10 GB. Save refuses when the files need more than is free less 1 GB.
   Files are copied from the zip one at a time, never held in memory.

## Formats
Day One: `*.json` at the root (one per journal), `{metadata, entries:[{uuid, creationDate (UTC ISO), timeZone,
text (Markdown, punctuation escaped with backslashes), richText (JSON string), tags[], starred, isAllDay,
location{placeName, localityName, country}, photos[], videos[], audios[], pdfAttachments[]}]}`. Media carry
`identifier, md5, type|format, orderInEntry, duration, filename`; files are `photos/<md5>.<ext>`, `videos/`,
`audios/`, `pdfs/`. Text places them as `![](dayone-moment://ID)`, `dayone-moment:/video/ID`, `/audio/ID`,
`/pdfAttachment/ID`: drop those lines. No `text`: use richText's `contents[].text`.

Apple Journal: a folder (often wrapped in `AppleJournalEntries/`) with `index.html`, `Entries/*.html`, one per
entry, and `Resources/` holding media by id (`.heic .jpg .png .mov .mp4 .m4a .caf`) and maybe `.json`
sidecars. In an entry page the day is in an element of class `pageHeader`, in the phone's language and
format ("Wednesday, August 28, 2024", "28 August 2024", "2024年8月28日"); file names often start
`YYYY-MM-DD`; a title may have class `title`; body in `<p>`; media in `<img src="../Resources/...">` and
`<video><source>`, audio likewise or as a link; map, workout and state-of-mind cards have text but no media.
Prefer the file name's date; else parse the header; ambiguous numeric dates (03/04/2024) are settled by
the rest of the export (any part over 12) or left out with a note. Card captions must not end up in the body.

## Data
Migration `016_imports.sql` (renumber at merge if taken; 014 and 015 are on another branch):
`entries.ai_mode text not null default 'full'` with a check; `imports`; `import_items` (import_id, position,
uid, occurred_on, occurred_at, body, media jsonb, source jsonb = the original record, status
pending|saved|skipped|failed, reason, entry_id; unique (import_id, uid)). NUL characters are stripped. Both
tables go in the full export.

## Pictures that a browser cannot show
Apple exports HEIC; only Safari shows it. At save, a HEIC original gets a derived JPEG (`files.role`
`display`), made by `heif-convert` (Debian package `libheif-examples`, added to the Dockerfile; ffmpeg 5.1 there
cannot decode HEIC). The media route serves it unless `download=1`. Tool missing or failing: the original is
still saved.

## Safety
Untrusted zip and HTML: entry names are never used as paths; reject encrypted zips; cap one JSON at 64 MB and
one HTML page at 5 MB with a sentence saying to export a shorter range; count real bytes, not the header's;
one import scanning or saving at a time. Server memory is 512 MB. HTML is parsed to plain text, never stored
as HTML to be shown. Journal text never reaches logs or error messages.

## App
`/import` (a stack screen like `/tracks/new`), linked from Settings under "Your journal" and quietly from
Capture's import line. Steps on one page: how to export (Day One, Apple Journal), choose the zip, upload with
progress, what was found with samples and notes, "Save N entries" (says it is free and that no AI reads them),
progress, done. Then, apart from it, "Read them with AI": what it adds and does not do, the years with
estimates, the limit, "Read N entries, up to $X", progress, pause, carry on. Past imports with undo.
Leaving and coming back finds the running import. The entry page: an imported picture shows with no
"Reading the page"; a stored recording says it has not been transcribed; a line says where it came from.
Copy: short, plain, no exclamation marks. Works in all twelve looks and on the iPhone.

## Corrections from planning (these win over the text above)
Plan (L, by planner, claude-opus-5-6 high). Risky: yes (state machine, money, untrusted files).
- **Chain modes.** `startChain` reads (or, for the feeder, sets) `ai_mode` in its own transaction and hands it to
  `queueFirst`; the job carries `mode`, missing means `full`. `enqueueProcessing` filters `assetIds`: `off` = text
  originals and additions; `quiet` = all but original images. The steps after segment become a list by mode, used by
  `stepOf`, `reachedBy`, `nextOf` and the first queue: `off` = [propose]; `quiet`, `full` = all four. `proposeJob` stays
  the settling step in every mode and calls `propose()` only for `full`. `connectJob` skips `summarise` in `quiet`.
- **Re-split.** The rules-only split writes `output.without_model: true`; `needsSegment` is true when the mode is not
  `off`, a segment model is available and the run has `without_model` with `method: "rules"`.
- **Priority** comes from the request (`background: true`), not the mode, so an edit by hand never waits behind a
  batch. With concurrency over 1, one worker per pipeline queue takes only `minPriority: 0`.
- **resolve in `quiet`** records unclear candidates in its run and inserts no question; it renames, teaches or merges
  only entities with no active mention in a `full` entry. `goals()` in propose counts only `full` entries.
- **Limit gate.** The import's limit also joins the meter gate, before every paid call, raising `BudgetReached`. A run
  with a model but unknown cost pauses reading. "Read" is judged by `readInFull` (propose.ts), not by `ready`.
- **Feeder.** Job `imports.feed`: lock the import row; reconcile items marked `reading`; claim the next (newest first)
  with its estimate; commit; then start the chain. Wait if some are under way, pause only when none are. Never feed
  an undone import. Undo pauses reading first.
- **Zip row**: `files.role = 'import_zip'`, left out of backups; `imports.file_id` ON DELETE SET NULL; the hourly
  clean-up removes those with no live import, or uploading for over two days. A separate `discardImportZip` in
  storage. The signed id is never returned.
- **JSON** is split as a stream and parsed one entry at a time (cap 5 MB each): a 64 MB parse took 536 MB of memory.
- `toWellFormed()` as well as stripping NUL. Two entries with one uid in an export: the second is noted.
- Each copy's storage key is recorded in the item before writing, so a retry reuses it.
- Reading shares the monthly budget: the default limit offered leaves $5 of it for new entries.
- The page says to keep the export: PDFs and odd files do not come in.
