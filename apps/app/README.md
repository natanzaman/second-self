# Second Self app

One Expo (React Native) codebase that ships two things: the iPhone app and the
web app. Screens are written once in `src/screens`; the few places where the
phone and the browser genuinely differ are paired files (`*.native.ts(x)` and
`*.web.ts(x)`), and Metro picks the right one.

| What differs | Phone | Browser |
| --- | --- | --- |
| Session | Bearer token in the Keychain (`lib/storage`) | httpOnly cookie plus CSRF token |
| Outbox storage | Files in the app's documents with an index (`lib/outbox/device`) | IndexedDB |
| Voice | `expo-audio`, keeps recording when locked (`lib/recorder`) | MediaRecorder in pieces, screen wake lock |
| Pages and film | `expo-camera` in place of the ink trace (`screens/capture`) | File input with camera capture; MediaRecorder |
| Uploads | Native upload that continues in the background | XHR with progress |
| Media playback | Short-lived private link from `/media/link` (`lib/media`, `ui/players`) | The redirecting media URL with the cookie |
| Export | Share sheet (`lib/thisDevice`) | Browser download |
| Reminders | Local notifications scheduled on the phone while the server has no Apple key, pushed by the server once it has one (`lib/localReminders`, `lib/thisDevice`) | Web push, shown by the service worker (`public/sw.js`) |

## Screens

Capture is home. Today is the day on one screen: the plan an entry held (one
button confirms it), the schedule, tasks and reminders you accepted, and what
the day's entries say got done. Inbox holds what your entries suggested, each
with the words that triggered it; nothing becomes a task, a reminder or part of
your schedule until you accept it there. People lists the people, places,
projects and interests your entries mention, each with a sheet of what you have
said. Timeline, Search and Settings are as before.

Core memories are made by hand: on an entry, every moment has a quiet
"Remember this", and so does each plan, thing done and self-description found
in it (prefilled with its words). The Core memories screen lists them with
their kind, level and passages; one memory's page has the full evidence trail
(each quote opens the entry at that moment), its level changes, and the level
to set in one tap. A goal accepted in the inbox becomes one too.

Tracks are things you keep track of over time, in one of four shapes: every
day (ticked, or counted toward an amount a day), certain days (set days of the
week, or a number of times a week), stop doing (kept unless you mark a slip)
and goals (steps, which are tasks, toward an optional date or total). The
Tracks tab puts today's first, each marked in one tap, then the rest, the
goals, and, folded away, what is paused, done or archived; group chips filter
it, and the groups are changed from the last chip. A track's page has its
stats, a month of days to mark, clear or note, and edit, pause, finish and
archive; a goal's page has its steps instead. Today shows a small block of the
tracks due today. Any track but a goal can have a cue ("When" in the form, or
"Instead" for stop doing), typed by you and shown under its title and in its nudge. What is worked out from the journal's data (the week strip,
the month grid, the sections) is in `lib/tracks.ts`, with unit tests.

A phone has five tabs (Capture, Today, Tracks, Timeline, People); Inbox is
reached from Today, Search and Core memories from links at the top of
Timeline (Core memories also from Today), and Settings from a link at the top
of Capture and Today. A wide screen lists all nine in its rail. An entry or a sheet opens on top of
these, and going to a place closes it (`useGo` in `ui/Shell`).

Reminders, and the nudge a daily or weekly track can have, are the only things
that notify, and only after you turn the switch on in Settings. Nothing asks
for permission at launch. When the server has no Apple key, an iPhone sets
both as local notifications itself (`syncLocalReminders`): each scheduled
reminder, and each track nudge for the journal's today and the six days after
(`plannedNudges` in `lib/notifications.ts`), the 60 soonest together. They are
set again when the app opens, on Today, and after a track is made, edited,
paused or marked, so a kept day's nudge is taken back. Open screens of tracks
load again when the app comes back to the foreground, and marking "today"
first checks that the journal's day has not moved on.

All record and request types come from `@second-self/shared`.

## Looks

The app can wear twelve looks, picked under "Look" at the top of Settings:
Original (which follows the system's light or dark setting), seven design
directions and four journal skins. Each look is one object in `src/looks.ts`:
its colours (including the primary button's `accent`, the voice line's
`trace` and a skin's `cover`), its faces (five interface weights, a display
face for big dates and titles, a timer face and a reading face), how the
display face is sized and cased, corner radii, the paper behind reading text
(plain, ruled, dots or margin) and how the round key is drawn. Screens never
name a look; they read the active one with `useTheme()` from `src/theme.ts`,
and big titles go through `displayType()`.

To add a look: add its object to `src/looks.ts` and to `LOOKS`, put any new
font files in `src/lookFonts.ts` (installed with `npx expo install
@expo-google-fonts/<family>`, one import per weight), then run
`node apps/app/e2e/looks-data.cjs` (looks.cjs also runs it first). It checks,
for every look: ink, soft ink, `ok` and `alert` on both papers 4.5:1; button
text on the accent 4.5:1; marker text on the marker 4.5:1; recording red on the
paper 3:1; ink against `line` 3:1 (a focused field turns its border to ink);
the accent is neither the marker nor the recording red; on a skin, text and the
focus ring on the cover; the status bar's text on the cover band; and that the
phone's splash is the default look's paper. `alert` (error text) is derived
from `record`, darkened or lightened until it reads; `record` itself is kept for
the record key, its dot and the pen while recording. `e2e/looks.cjs` drives the
picker in a browser.

The choice is kept on the device (`lib/storage`), so a phone and a browser
each have their own; a device with none starts on Afterhours. Only the active
look's faces are loaded: the starting look's before the app shows, a newly
picked look's when it is picked (the picker also loads each look's display face
for its own name). Red still means only recording, and the marker only an
unsure word, in every look.

## Web

```sh
npm run build --workspace @second-self/app   # exports to apps/app/dist
```

The API serves `apps/app/dist` (its `WEB_DIST`), so run the API and open it.
For live reload while working on screens: `npx expo start --web` from this
directory, with the API on the same origin behind a proxy, or use the export.

`public/` holds what the web app needs beyond the bundle: the HTML template,
the manifest, the icons and the service worker (offline shell, cached assets,
files shared into the installed app). The page has no inline scripts, so it runs
under `script-src 'self'`.

## iPhone

Nothing native is checked in. The `ios/` project is generated from
`app.config.ts` by Expo each time it is built.

You need: an Expo account (free), your Apple developer account, and the
address of a running API. A TestFlight build must reach the API over https.

```sh
cd apps/app
npx eas-cli@latest login
npx eas-cli@latest init          # creates the project; copy the id it prints
```

Put that id in `EAS_PROJECT_ID` (an environment variable, or the constant at
the top of `app.config.ts`), and replace `CHANGE-ME` in `eas.json` with the
API's address for each profile.

**On your own phone while developing** (a development build that loads the
code from your computer):

```sh
npx eas-cli@latest device:create                          # registers your iPhone, once
npx eas-cli@latest build --platform ios --profile development
# install it from the link EAS prints, then:
EXPO_PUBLIC_API_URL=http://<your-computer>.local:3000 npx expo start --dev-client
```

**TestFlight:**

```sh
npx eas-cli@latest build --platform ios --profile production   # asks for your Apple sign-in and makes the certificates
npx eas-cli@latest submit --platform ios --profile production  # uploads the build to App Store Connect
```

Then in App Store Connect, under TestFlight, add yourself as an internal tester
and install with the TestFlight app. The bundle identifier is
`com.natanzaman.secondself`; change it in `app.config.ts` if you want another.

## Checks

```sh
npm run typecheck --workspace @second-self/app
npx expo export --platform ios     # bundles the phone app's JavaScript
npx expo-doctor
```

`e2e/` drives the web export in Chromium with a fake microphone and camera
(`journey.cjs`, `installed.cjs`), and `phone-contract.cjs` makes the phone's
exact requests against the API from Node. See the comment at the top of each.

`tracks.cjs` makes one track of each shape through the app against the real
API, marks today, opens a track's and a goal's page, checks the block on Today
and the wide rail, and looks at the tab in two other looks.

For phase 2: `phase2-screens.cjs` walks Today, Inbox, People and the entry
additions over one small journal, either against `standin.cjs` (a stand-in API
that serves the contract's shapes from memory, so the screens can be looked at
with no backend) or against the real API seeded from `phase2-seed.sql`.
`core-memories.cjs` walks "remember this" and the core memory screens over
the same seed. `phase2-journey.cjs` is the same ground with real models: entries that mention
people and plans, the inbox, the plan confirmed, an evening entry that marks
things done.

One thing to know when writing these: the places stay mounted when you leave
them (inert, underneath the one you are on), so a lookup by test id or label
can match a screen that is not showing. The phase 2 scripts look things up with
`:not([inert] *)`.

## Not yet checked on a real phone

Nothing native can run without a device. The phone-only paths are verified by
types, by bundling and by inspecting the generated `Info.plist`, not by use:
recording with the phone locked, the camera, film, the Keychain, background
upload, the share sheet and push registration. From phase 2, the same goes for
reminders scheduled as local notifications (and tapping one to open Today), the
date and time pickers in the forms, the five tabs on a real screen, and reading
the device's time zone. The Tracks screens, the number pad for amounts, and a
tapped track nudge opening its track have not run on a phone either. The
server puts a push's ids under the payload's `body`, which is what
expo-notifications 58 gives the app as `content.data` on iOS; `tapTarget`
reads that, then the push's whole payload (`request.trigger.payload`), and a
local nudge carries `track_id` in its own data.

The phone's outbox index is replaced crash-safely: each change is written whole
to `outbox/index.next.json`, the old index is kept as `index.prev.json`, and
only then does the new copy become `index.json`. If the index is cut short or
unreadable, the previous copy is used, and every capture file in `outbox/` or
the recorder's folder (`ExpoAudio/`) that no copy lists is listed again as a
new entry dated from the file (`lib/outbox/recovery.ts`). A copy that exists but
cannot be read (a passing error, or iOS file protection before the first
unlock) is never taken as empty: nothing is written until it reads, and a
capture tried meanwhile fails visibly instead. Removing an item deletes its
files before the index changes; a file that cannot be deleted is kept on the
index's list to delete, so it is never brought back and is retried at launch. That decision logic
has unit tests (`apps/app/test`, run by `npm test`); the file moves themselves
have not run on a phone.

One thing to test first: a voice recording is an `.m4a`, which iOS completes
only when recording stops. If the app is killed mid-recording (not merely
locked), the file may be unreadable. `lib/recorder.native.ts` says how to
switch to an uncompressed format that survives being cut off.
