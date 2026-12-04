# Second Self

A private journal you talk, write, photograph or film into. Every entry is kept
exactly as you made it, turned into text in the background, and split into
moments that later phases build a memory core on.

This repository is **phases 1 and 2 of the spec**, in TypeScript end to end:
capture, then basic extraction. Each entry is read for the people, places,
projects and interests in it and for what you plan, promise and get done. Plans
become suggestions in an inbox; nothing becomes a task, a schedule item or a
reminder until you accept it.

- `apps/api` the backend: Node, Fastify, Postgres with pgvector, a job queue in
  Postgres, S3-compatible media storage, hosted AI models behind one interface
- `apps/app` one Expo (React Native) codebase that ships the iPhone app and the
  web app
- `packages/shared` the records and routes, defined once and used by both

Each app has its own README with the details: [apps/api](apps/api/README.md)
(commands, every environment variable, the pipeline, rulebooks, production) and
[apps/app](apps/app/README.md) (what differs between phone and browser, running
on an iPhone, TestFlight).

## Run it

You need Node 22, Postgres 16 with the `vector` extension, and ffmpeg.

```sh
npm install
npm run dev         # builds the web app, then the API on :3000 serves it
npm test            # backend tests against a real Postgres, then the app's unit tests
npm run typecheck   # all three packages
npm run build       # web app into apps/app/dist, API into apps/api/dist
```

Open http://localhost:3000. The first visit creates the one account: email,
password, then an authenticator-app code as the second factor. Keep the
recovery codes it shows you.

Without any API keys, typed entries work fully. Voice, film and photographed
pages are stored safely and wait, marked "Needs another try", until a model is
configured (`SECOND_SELF_OPENAI_API_KEY`, `SECOND_SELF_ANTHROPIC_API_KEY` for
Claude, `SECOND_SELF_GEMINI_API_KEY` for search by meaning,
`SECOND_SELF_ASSEMBLYAI_API_KEY` or `SECOND_SELF_DEEPGRAM_API_KEY` for speech, or
the `AI_*` settings in the API's README). Each key is read from its
`SECOND_SELF_` name first; the older generic name without the prefix
(`OPENAI_API_KEY` and so on) is read only when that is unset, so a shell
shared with other projects can keep this app's keys apart.

## The iPhone app

Built with Expo's build service and installed through TestFlight; the steps are
in [apps/app/README.md](apps/app/README.md). It needs an Expo account, your
Apple developer account, and the https address of a deployed API. Hosting for
the API runs on Render (decision 0007; the address is in apps/app/eas.json).
A TestFlight build waits on Natan (see docs/OPEN_ITEMS.md).

## Rules the build holds to

- Raw files and original transcripts are never changed or deleted. Corrections
  are new versions; replaced moments are kept, marked inactive.
- An upload is confirmed the moment the file lands. Processing runs afterwards,
  one retryable job per pipeline pass, and a failure never loses the entry.
- The entry date is separate from the upload date.
- Low-confidence words from speech or handwriting are flagged for you to check.
- Every pass saves its input, output, model, cost and rule version.
- One owner: password plus authenticator code, private media links that expire,
  one-click export of everything.
- The schema already has moments, evidence, pipeline runs and core memories;
  the memory core itself arrives in phase 3.

## Checks

`apps/api` has the backend tests. `apps/app/e2e` drives the web build in
Chromium with a fake microphone and camera (`journey.cjs`, `installed.cjs`),
walks phase 2 with real models (`phase2-journey.cjs`) or seeded rows
(`phase2-screens.cjs`), and makes the phone's exact requests against the API
(`phone-contract.cjs`). `apps/app/e2e/run.sh <script>` runs one of them against
the built server and a fresh database; the test media is in `apps/app/e2e/media`.

Nothing native has been run on a device yet. Recording with the phone locked,
the camera, film, background upload, push registration and the phone's local
reminder notifications are checked by types, bundling and the generated iOS
configuration only. Reminders fire on the server on time, but delivery to a
browser or an iPhone has only been tested against local stand-ins: it needs
web push keys and an Apple push key, described in the API's README. The first things to try on a
real iPhone are listed at the end of the app's README.

## Not started

The memory core building core memories itself, importance levels set by a
rubric, the nightly and weekly passes, topic map and trends (phase 3; core
memories you make by hand, "remember this", already exist); the assistant (phase 4); the second self (phase 5); calendar
sync with Google and Apple; capture hardware.
