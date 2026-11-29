# HANDOFF: Second Self, after the TypeScript port

Written 2026-11-28 by the cloud session that built phase 1 and ported it.
Everything it did is on `main` at `77b3e7b` (plus the commit adding this file).
Delete this file once you have taken over.

Spec, the source of truth: https://claude.ai/artifact/XqjSvairBsDyoNySyMKXYr
Read its Decision log and Open questions first.

## What this is

A journaling app for one user (Natan). Entries go in as text, voice, a photo
of a handwritten page, or video. A background pipeline turns them into text
and splits them into moments. Later phases build "core memories" on those
moments. Only phase 1, capture, exists.

## Where things stand

- **Done:** phase 1, in TypeScript end to end. The earlier Rails API and Vite
  web client are gone from the tree (they are in git history before `77b3e7b`).
- **Not started:** phase 2 and everything after it. Do not start phase 2 until
  Natan says so.
- **Not deployed:** nothing runs anywhere but a developer machine. Hosting is
  the one open question in the spec.
- **No iPhone build exists yet.** It needs Natan's Expo and Apple logins and a
  deployed https API.

## Layout

| Path | What |
| --- | --- |
| `apps/api` | Backend: Node 22, Fastify 5, Kysely over `pg`, pg-boss job queue, ffmpeg. Serves the built web app too. |
| `apps/app` | One Expo SDK 58 codebase for the iPhone app and the web app (expo-router). Phone and browser differences are paired `*.native.ts(x)` / `*.web.ts(x)` files. |
| `packages/shared` | The records and routes, defined once (`domain.ts`, `api.ts`). Both apps import from here; neither redefines a type. |
| `apps/api/migrations` | `001` is the original schema, `002` the port's changes. |
| `apps/api/rulebooks` | Versioned instructions per pipeline pass. A version file never changes once used; add `v2.yml`. |
| `apps/app/e2e` | Browser checks and the phone-contract check. |

Read next: `README.md`, then `apps/api/README.md` (commands, every environment
variable, pipeline, production) and `apps/app/README.md` (phone vs browser,
development build, TestFlight).

## First run on the Mac

```sh
# Needs Node 22, Postgres 16 or newer with the pgvector extension, and ffmpeg.
# With Homebrew: node@22, a postgresql formula, pgvector, ffmpeg. Homebrew's
# pgvector is built for particular Postgres versions; if `CREATE EXTENSION
# vector` fails, use the Postgres version it names or build pgvector for yours.
createdb second_self_development
npm install
export OPENAI_API_KEY=...        # speech-to-text, embeddings; also vision and moment-splitting if no Anthropic key
export SECOND_SELF_ANTHROPIC_API_KEY=...  # optional: Claude for handwriting and moment-splitting (preferred over ANTHROPIC_API_KEY, which a Claude Code shell reads for itself)
export SECOND_SELF_ANTHROPIC_WORKSPACE_ID=wrkspc_...  # only if that key works for every workspace: the workspace id from the Claude Console
npm run dev                      # builds the web app, API on :3000 serves it
```

Open http://localhost:3000 and create the one account (email, password,
authenticator code). The journal starts empty: the test entries from the cloud
session were not carried over and were only test data.

There is no `.env` loading; the server reads the shell environment.

```sh
npm test            # 118 backend tests; creates and migrates its own database
npm run typecheck   # all three packages
npm run build
```

## What is verified

- Backend: 118 tests, including the 64 ported from the Rails version.
- Web build in Chromium against the built server with real OpenAI models:
  first run, write, talk (tap and hold), photograph a page, film, timeline,
  corrections, adding to a session, search by words and meaning, export,
  offline capture, a recording recovered after a killed tab, a file shared
  into the installed app, sign out and back in.
- The iPhone app's exact requests, made from Node against the API: 16 of 16.
- A Rails-era database migrated in place with every row and file intact.

To rerun the browser checks, see the comment at the top of each script in
`apps/app/e2e`. They need `playwright` resolvable by Node, an empty journal,
real API keys on the server, and a spoken `walk.wav` plus a `page.jpg` as
test media. Those two media files are not in the repository; the commit that
removed `e2e/make-media.sh` (`77b3e7b`) has the ffmpeg commands that make them.

## What is NOT verified

- **Nothing native has run on a device.** Recording with the phone locked, the
  camera, film, the Keychain session, background upload, the share sheet and
  push registration are checked only by types, by bundling for iOS, and by
  inspecting the generated `Info.plist`.
- **The Claude adapter has never made a live call** (`apps/api/src/ai/providers/claude.ts`);
  it is tested against a local stand-in. OpenAI answered for every model role.
- **The S3 storage driver has never touched a bucket.** Only local disk ran.
- **Real handwriting has never been read.** The test page was typed text
  rendered as an image.
- `expo-doctor`: 18 of 20 checks passed; the other two need Expo's servers,
  which were unreachable from the cloud session. Run it again on the Mac.

## Known gaps and first things to test on a real iPhone

1. **A voice recording killed mid-way.** Voice is recorded as `.m4a`, which
   iOS completes only on stop. If the app is killed (not merely locked) while
   recording, the file may be unreadable. `apps/app/src/lib/recorder.native.ts`
   documents the switch to uncompressed WAV. Test this before trusting long
   walk-and-talk sessions.
2. **A film killed mid-recording is not recoverable.**
3. **Sharing a file into the iPhone app is not built.** Import from Files or
   Photos covers it. The web app's share target is kept.
4. **Search stems words as English.**
5. **A file shared into the web app arrives without its original date** and is
   filed under today.

## Decisions waiting on Natan

- **Hosting.** The API needs one Node process with ffmpeg, Postgres with the
  `vector` extension, and a private S3-compatible bucket. With a bucket, the
  browser and phone upload to it directly, so it needs a CORS rule for `PUT`.
  Production settings are in `apps/api/README.md`.
- **The iPhone build.** Steps are in `apps/app/README.md`. He must supply an
  Expo account, his Apple team sign-in, the EAS project id, and the API's
  https address in place of `CHANGE-ME` in `apps/app/eas.json`. The bundle
  identifier is `com.natanzaman.secondself`. A development build can talk to
  the API on the Mac over the local network before hosting exists.

## Suggested order from here

1. Run it locally and journal a real entry of each kind.
2. Make a development build and put it on the iPhone; work through the list
   under "first things to test on a real iPhone".
3. Decide hosting, deploy the API, then cut the TestFlight build.
4. Benchmark models on real entries (the spec asks for this in phase 1):
   swap an `AI_*` setting, re-run a date range with
   `npm run pipeline:rerun`, compare the runs on the entry screen.
5. Only then, and only when Natan says so: phase 2.

## Rules the build must keep holding to

- Raw files and original transcripts are never changed or deleted. The
  database enforces this for `assets.body/kind` and for transcript text.
- An upload is confirmed the moment the file lands; processing runs after,
  one retryable job per pipeline pass, and a failure never loses the entry.
- Entry date is separate from upload date.
- Transcripts are editable; the machine original stays as a version, and
  replaced moments are kept, marked inactive.
- Low-confidence words from speech or handwriting are flagged.
- Every pass saves its input, output, model, cost and rule version in
  `pipeline_runs`.
- Single user: password plus authenticator code, private media links that
  expire in five minutes, one-click export of everything.
- No built-in prompts anywhere. No notification cap or quiet hours for now.
- Journal text never goes to the server logs.

## How Natan wants the work done

- Parallel agents, each in its own git worktree and branch, merged straight
  into `main`. No pull requests.
- Change the shared contract in `packages/shared` first, then both sides.
- Check current docs before choosing libraries, versions and Expo modules.
  `apps/app/AGENTS.md` says the same for Expo: do not trust remembered APIs.
- Stop and report at the end of each piece of work: what changed, what is
  tested, what is not.

## Things that bit the last session

- The web app's outbox must never send before a session exists, and must
  refresh and retry a stale session itself rather than show a failure.
- Speech-to-text often returns unpunctuated text. Hence clause splitting
  (140 characters) and a recording time kept every 8 words.
- Running the production build locally over plain http needs `FORCE_SSL=false`,
  or the session cookie is never set.
- Production requires `SETUP_TOKEN` to create the account, and does not
  migrate on boot unless `MIGRATE_ON_BOOT=true`.
- `SECRET_KEY_BASE` (and `ENCRYPTION_KEY`, derived from it when unset)
  encrypts the second-factor secret. Changing it locks the owner out.
- Character offsets (moments, uncertain words) are UTF-16 units on both sides.
