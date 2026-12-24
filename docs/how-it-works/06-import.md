# Import an old journal

Last verified: 2026-12-24

## What it does
Brings a Day One (JSON) or Apple Journal (HTML) export zip in as ordinary entries on the days they were written. Saving is free and calls no model. Reading them with AI is a separate step the owner starts, with an estimate first and a dollar limit.

## Steps
1. Upload: `POST /api/imports` makes the row and a signed upload; the zip lands in storage as a file with role `import_zip`.
2. Scan (`imports.scan`): reads the zip in place, writes one `import_items` row per entry, and shows counts, samples and what is left out. Nothing is in the journal yet. An entry already imported (its uid) is skipped.
3. Save (`imports.save`): one transaction per entry; media are copied out of the zip, checked by size and CRC-32. The entry gets `ai_mode = 'off'`: its chain splits by rules only and settles. HEIC photos get a JPEG beside them (`files.role = 'display'`). When all are saved the zip is deleted.
4. Read (optional, `imports.feed`): newest first, three at a time, `ai_mode = 'quiet'`. Quiet runs segment, extract, resolve and connect, never `propose`: no tasks, reminders, ticks or inbox questions, and photos are not read as handwriting.
5. Sheets (`imports.sheets`): once all are read, one summary per person and thing. If the limit or an outage stops only these, the reading still ends as done and says so.
6. Undo archives the import's entries and pauses reading; "Bring them back" restores them.

## The limit
- The feed starts an entry only when spent plus expected fits under the limit; a gate asked before every paid call stops one that would start at or past it. The last call can run over by its own cost.
- The limit is inside the month's budget (`AI_MONTHLY_LIMIT_USD`). A model without a known price is refused.

## Files
- Contract: `packages/shared/src/imports.ts`. Migration: `apps/api/migrations/016_imports.sql`.
- Server: `apps/api/src/imports/` (`zip`, `day-one`, `apple-journal`, `dates`, `scan`, `save`, `undo`, `estimate`, `reading`, `display`), `http/routes/imports.ts`, `imports-read.ts`; modes in `pipeline/chain.ts` and `index.ts`.
- App: `apps/app/src/screens/import/`, `lib/imports.ts`, `lib/importUpload.*`.
- Browser check: `apps/app/e2e/import.cjs`.

## Invariants
- No model is called for an imported entry until the owner presses Read. Editing one by hand follows its mode.
- Names inside a zip are looked up, never used as paths. Error messages and logs carry no journal text.
- An import is never fed while undone.

## Failure modes
- Damaged, encrypted, nested or wrong-format zip: a sentence saying what to export instead.
- Save stops part way: what was saved stays; save again, or undo it.
- A page whose day cannot be read is left out with a note. PDFs and odd files do not come in; the page says to keep the export.
- A process dies: the 15-minute sweep feeds what was left standing.
