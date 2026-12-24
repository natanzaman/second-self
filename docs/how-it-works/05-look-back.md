# Look back

Last verified: 2026-12-24

## What it does
Brings old entries back, and holds three things the owner makes by hand: letters, chapters and decisions. Nothing here calls a language model or suggests anything; every read is over what the pipeline already stored.

## Steps
1. `/look-back`: the year as days of ink, this day in earlier weeks, months and years (also a block on Today), a day at random (at least 14 days old), and a shelf of links to the rest.
2. Echoes, under an entry: up to four other days whose moments sit close to this entry's, from the embeddings `connect` stored.
3. Letters: sealed until a day. Until then the API sends the date and never the text; opening is a separate step. Today says when one is ready.
4. Chapters: a title and a range of days; its page counts the entries, people, places and projects in it.
5. Decisions: what, why, what is expected and how sure, with a day to look again. A review records the verdict and outcome; after it, the record it was judged against is fixed.
6. The wall (`/wall`): every photographed page and film, newest first.
7. The book (`/book`, `GET /api/book`): a range of days as one self-contained page to print. Pictures are converted one at a time, 30 s each at most; a failure part way says so on the page.
8. Listen back (`/listen`): voice entries played one after another, the words following along.
9. Search filters: `kind`, `entity`, `from`, `to`, with or without words. Quick jump (web only): Cmd/Ctrl+K, and single keys (`?` lists them).
10. Cues on tracks: the owner's own words for when, or for what instead; shown with the track and in its nudge.

## Files
- Contract: `packages/shared/src/lookback.ts`, `keepsakes.ts`, `listen.ts`, `api.ts`.
- Server: `apps/api/src/domain/` and `http/routes/`: `look-back.ts`, `letters.ts`, `chapters.ts`, `decisions.ts`, `book.ts`, `listen.ts`; migrations `014_letters_chapters_decisions.sql`, `015_track_cues.sql`.
- App: `apps/app/src/screens/LookBack.tsx` and the folders `lookback`, `letters`, `chapters`, `decisions`, `listen`; `ui/QuickJump.web.tsx`.
- Browser checks: `apps/app/e2e/look-back.cjs`, `keepsakes.cjs`, `find.cjs`, `listen.cjs`.

## Invariants
- A sealed letter's text leaves the server only in the full export, which is complete on purpose.
- A save carries a `client_uid`, so a repeat after a lost answer makes nothing twice.
- Days are the owner's days, by the entry date.

## Failure modes
- No embeddings: echoes are simply absent.
- A picture that cannot be converted leaves a line in the book in its place.
