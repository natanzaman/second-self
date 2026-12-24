# Brief: Letters, Chapters, Decisions, the wall, the book, search filters and quick jump

Plan (L, by subchat-orchestrator, claude-opus-5-6 effort unknown): six features built side by side from one laid groundwork.
Goal: Natan can reach more of his journal and keep more in it, free of model cost. Done when each part's tests pass, the whole suite, typecheck and build pass together, and a browser walk covers each.
Files: each part owns only the files its section names. Approach: the contract (`packages/shared/src/keepsakes.ts`), the migration, the table types, the export, and every route, screen and link are already stubbed and wired, so parts never edit the same file.
Rejected: phase 3 and 4 ideas (AI reviews, trends, chat), calendar sync: on hold.
Main risk: six parts that each work and do not fit; the final joint run is the check.
Not risky: the migration only adds tables.

Rules for every part
- Read `AGENTS.md`; the contract is fixed: report a problem with it, do not change it. Fill in the stubs you own; add new files only beside them. Do not edit `app.ts`, `schema.ts`, `_layout.tsx`, `Shell.tsx`, `Today.tsx`, `LookBack.tsx`, `Shelf.tsx`, migrations or docs unless your part says so.
- You are alone in your git worktree. Do not commit, push or merge.
- API: domain logic in `apps/api/src/domain/<part>.ts`, thin routes, bodies read with `http/validate.ts`; put a plain sentence for each field there only through the messages your route throws (`invalid(...)`) so nobody edits validate.ts. `today()` in `domain/entries.ts` is the owner's day. Journal text never reaches logs or error messages. Tests in `apps/api/test/<part>.test.ts` with the helpers in `test/support`: first the test, then the code. Look at `domain/look-back.ts`, `http/routes/look-back.ts` and `test/look-back.test.ts` for the house style.
- App: use the pieces in `ui/` and the theme's colours only; it must read well in all twelve looks. Copy is short, plain and in the app's voice: no exclamation marks, no scores, no streaks, no nagging, no prompts to write. Offline and errors use Notice as Timeline does. Buttons cannot be pressed twice into two saves. Screens opened on top have a soft "Back to look back" link like the one on the entry screen (`useGo()("/look-back")`). Give what a browser check needs a testID. Read `apps/app/AGENTS.md`; pure helpers go in `apps/app/src/lib/<part>.ts` with tests in `apps/app/test/`.
- It must work on the iPhone as well as the web: anything browser-only goes in paired `*.web.ts(x)` / `*.native.ts(x)` files.
- Check with only your own tests (`TEST_DATABASE_URL=postgres:///second_self_<part>_test npx vitest run test/<part>.test.ts` in `apps/api`) and `npm run typecheck`. Four cores are shared by six agents: no full suite, no build.
- About 12 minutes. Report: files, test counts, choices made, anything unfinished.

## letters
Owns: `domain/letters.ts`, `routes/letters.ts`, `screens/letters/*`.
Contract section "letters". A sealed letter's text never leaves the server before its day, not in the list and not in an error. The first open sets `opened_at`; a race opens it once. New letter: a large writing field, a date with quick choices (one month, six months, one year, five years) and `DateField`, a line saying it cannot be read or changed until then. Leaving with unsaved text keeps the draft on this device (`lib/storage`), cleared on save. The list shows sealed ones as closed envelopes with only their two dates. Opening one from `ready` is a small moment: the seal, then the text on `Paper`. `LettersReady` on Today: one line per ready letter, "A letter you wrote on 3 March is ready to open."

## chapters
Owns: `domain/chapters.ts`, `routes/chapters.ts`, `screens/chapters/*`.
Contract section "chapters". The list is a vertical line of life: each chapter with its span, length in plain words and entry count, overlaps shown side by side or indented. The chapter page: title, dates, note, "214 entries over 96 days, 48,120 words", who and what came up (links to `/people/:id`), then its entries oldest first with `EntryRow` and "Show later entries"; edit, archive and bring back. `ChapterForm` serves new and edit (an `id` search param).

## decisions
Owns: `domain/decisions.ts`, `routes/decisions.ts`, `screens/decisions/*`.
Contract section "decisions". `editable` is while the owner's today is the day the row was created (created_at in the owner's zone). Making one: what you decided, why, what you expect, how sure (five plain choices mapped to 50, 60, 75, 90, 99, or left out), when to look again (one month, three months, a year, a day, or never). The page shows what was written then; when due or whenever wanted, "How did it turn out?" with the three verdicts and a note, original and outcome side by side when wide. The list has due, waiting, looked at again; above the reviewed ones, once there are at least 5 with a confidence, one factual line such as "When you were 90% sure, it went as expected or better 7 times out of 9." `DecisionsDue` on Today: one line per due decision.

## wall
Owns: `domain/wall.ts`, `routes/wall.ts`, `screens/wall/*`, and `domain/book.ts`, `routes/book.ts`, `screens/book/*`.
Wall: a grid of photographed pages and films by month, all or pages or films, tapping opens the entry; tiles load their picture lazily through the existing media link route (`lib/media.ts`), only when near the screen; films show a still or a plain tile with their length.
Book: the server writes one self-contained HTML page: a cover with the range, a page per month, each entry's date and current text, photographed pages inlined as downsized JPEG data URLs through ffmpeg (as `media.ts` runs it), print CSS with page breaks and page size, everything escaped, right-to-left text right (`dir="auto"`), no script, with a strict Content-Security-Policy header; at most 2000 entries, else 422 with a sentence asking for a shorter range. Stream it, one entry at a time. The app screen: this year, last year, or two dates, then "Open the book" on the web in a new tab, and on the phone the same way the export reaches it (`lib/thisDevice`).

## search
Owns: `domain/search.ts`, the search route in `routes/journal.ts`, `screens/Search.tsx`, `packages/shared/src/api.ts` search section, `apps/app/src/lib/searchFilters.ts`.
The API already takes from, to and kind; the screen offers none. Add filters: kind, when (any time, this month, this year, two dates), and who or what (one entity: add `entity=<id>` to the API, meaning moments that mention it, following merges as `domain/entities.ts` does). Filters live in the address like `q`. With filters and no words, show the newest matching moments (`matched: "words"`, no highlight). Filters fold behind one "Filter" line that says what is on ("Voice, this year, Dana") with "Clear". Existing behaviour without filters stays exactly the same; `test/journal.test.ts` must still pass.

## jump
Owns: `ui/QuickJump.tsx` (may become `.web.tsx` and `.native.tsx`), `ui/quickjump/*`, `lib/quickJump.ts`.
Browser: Cmd or Ctrl and K opens a palette over the app: places (every rail place, letters, chapters, decisions, wall, book, new letter, new decision, new track), people and interests, tracks, and, for two letters or more, journal passages from `/api/search`. Fuzzy ranking in a pure, tested function (prefix, then word start, then letters in order; accents ignored). Arrows, Enter, Escape, focus kept inside and given back, a proper combobox and listbox for screen readers, recent jumps first when empty. Also: `g` then a letter for the places and `/` for search, `n` for a new entry, never while typing in a field or with a dialog open, and `?` shows the list of keys. The phone gets nothing (returns null). Do not register keys while signed out (it is mounted inside the Shell already).
