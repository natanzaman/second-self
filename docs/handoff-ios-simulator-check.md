# Handoff: first run of the iPhone app in the iOS Simulator (local Mac session)

Written 2026-11-29 by the cloud session. Natan asked for the phone side to be
tried in a simulator: "Anything on a phone: the new screens and the reminder
controls, including VoiceOver", and said a local Claude session may do it. The
cloud session has no Mac, so this is for a session running on the Mac in
`~/second-self`.

Progress log: `progress-local-setup.md` (repo root). Append with `cat >>`, never
rewrite it. Read first: this file, the last three sections of that log,
`apps/app/README.md`, `apps/app/AGENTS.md`.

## Purpose

Nothing native has ever run. Every phone-only path is checked only by types,
by bundling for iOS and by reading the generated `Info.plist`. This run is the
first look at the real app: find what breaks, fix what is small, report the rest.

## State of main (2026-11-29)

- Phases 1 and 2 are on main, plus: a language model per pass, reminder
  settings in the app, "Remember this" (core memories made by hand), Gemini
  embeddings, and the app's own Claude key name. 287 backend tests pass.
- In progress in the cloud on branch `second-self-speech-providers`: AssemblyAI
  and Deepgram speech providers. Stay out of `apps/api/src/ai`,
  `apps/api/src/pipeline/normalize.ts` and `apps/api/rulebooks/normalize` until
  that is merged. Fetch and rebase often.

## Set up

1. `git pull`, `npm install`.
2. Use a separate database and port so Natan's own journal is untouched, and
   create a test owner there (you then hold its password and authenticator
   secret, and never need his):
   ```sh
   createdb -p 5433 second_self_sim
   PGPORT=5433 DATABASE_URL=postgres:///second_self_sim STORAGE_ROOT="$PWD/apps/api/tmp/sim-storage" PORT=3001 \
     npm run dev --workspace @second-self/api
   ```
   `STORAGE_ROOT` keeps the test recordings out of his journal's `storage` folder.
   `apps/app/e2e/phone-contract.cjs` shows the exact requests that create an
   owner with a token session (setup, then confirm with a TOTP code).
3. Models are optional for this run. With no keys, typed entries still work
   and the phase 2 screens can be filled from `apps/app/e2e/phase2-seed.sql`
   (see the comment at its top). If keys are in the shell, use their
   `SECOND_SELF_` names (`SECOND_SELF_OPENAI_API_KEY`, `SECOND_SELF_GEMINI_API_KEY`,
   `SECOND_SELF_ASSEMBLYAI_API_KEY`, `SECOND_SELF_DEEPGRAM_API_KEY`); the Claude
   key goes in `SECOND_SELF_ANTHROPIC_API_KEY`, never `ANTHROPIC_API_KEY`. Two known
   problems with the current keys are in "Known problems" below.
4. Build and launch in the simulator (needs Xcode and CocoaPods; the first
   build takes several minutes):
   ```sh
   cd apps/app
   EXPO_PUBLIC_API_URL=http://localhost:3001 npx expo run:ios
   ```
   The simulator reaches the Mac's `localhost` directly. The generated `ios/`
   folder is gitignored: do not commit it.

## What to check, in this order

Write down for each: works, broken (with what you saw), or cannot be checked
in a simulator.

1. Launch, first-run setup or sign-in with a token session, session kept
   after quitting and reopening the app (Keychain).
2. The five tabs, safe areas, fonts, light and dark, the Settings link.
3. Capture, write: type and save an entry; it appears on Timeline and is
   processed.
4. Capture, talk: grant the microphone, tap to start and stop, hold to
   record. The ink trace moves. The entry uploads and gets a transcript if a
   speech key is set.
5. Recording survival, the most important check:
   - lock the simulator (Device, Lock) during a recording, wait, unlock: is
     the whole stretch recorded?
   - quit the app from the app switcher during a recording, reopen: is the
     recording recovered and playable? `apps/app/src/lib/recorder.native.ts`
     explains the known risk (an `.m4a` is only completed on stop) and the
     switch to WAV. If the file is unreadable, make that switch, test first.
6. Capture, page and film: the simulator has no camera. Check that the app
   says so plainly and does not crash, and that importing a photo from the
   simulator's library works.
7. Entry screen: moments, playback seeking to a moment, "Remember this" form
   with the keyboard open, correcting a transcript.
8. Today, Inbox, People, Core memories: every list and page opens, back
   navigation does not stack screens, the date and time pickers work.
9. Settings: models in use; the Reminders steppers. For accessibility the
   simulator has no VoiceOver: use Xcode's Accessibility Inspector on the
   simulator and record each stepper's role, value and actions, and whether
   "Back to the default" is exposed as a button.
10. Notifications: turn the switch on (permission is asked only then), make a
    reminder two minutes ahead, wait: the local notification appears; tapping
    it opens Today. A server push can be imitated without an Apple key with
    `xcrun simctl push booted com.natanzaman.secondself <payload.json>`
    (payload: `{"aps":{"alert":"Call Dana"},"reminder_id":1}`).
11. Export: the share sheet opens with the zip.
12. Offline: stop the API, write an entry, start it again: the outbox sends it.

Useful: `xcrun simctl io booted screenshot <file>` for screenshots,
`xcrun simctl privacy booted grant microphone com.natanzaman.secondself`.
Drive the screens with whatever simulator tool the session has; ask Natan
before installing a new one.

## What a simulator cannot tell you

The camera, recording in a pocket with the phone really locked, VoiceOver
itself, delivery through Apple's push service, background upload on a mobile
connection. Those need a development build on his iPhone
(`npx expo run:ios --device`).

## Known problems to keep in mind

- The Claude key saved for the cloud is not scoped to a workspace: Anthropic's
  API refuses it without an `anthropic-workspace-id` header. No Claude call
  has succeeded yet. Either a workspace-scoped key or support for a workspace
  id in `apps/api/src/ai/providers/claude.ts` is needed; Natan has been asked.
- The Gemini key used in the cloud is on Google's free tier (a probe call to a
  paid-only model answered "limit: 0 ... on Free Tier"). Google uses free-tier
  content to improve its products. Do not send real journal text with a
  free-tier key: enable billing on that project, or set
  `AI_EMBEDDING=openai:text-embedding-3-small`.

## How Natan wants the work done

- Regression test first for any fix; run `npm test` and `npm run typecheck`
  yourself before saying done or committing.
- Your own branch, explicit `git add <paths>` (never `git add -A`), rebase on
  `origin/main`, `git merge --no-ff` into main, push. No pull requests. Never
  rewrite history.
- Ask before any paid run beyond a few cents and before anything dangerous.
- Decisions for Natan as plain numbered questions, recommended option first.
- Stop and report at the end: what changed, what is tested, what is not.
  Put the result in `progress-local-setup.md` and in the final message.
