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
| Export, push | Share sheet; device registration (`lib/thisDevice`) | Browser download; none |

All record and request types come from `@second-self/shared`.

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

## Not yet checked on a real phone

Nothing native can run without a device. The phone-only paths are verified by
types, by bundling and by inspecting the generated `Info.plist`, not by use:
recording with the phone locked, the camera, film, the Keychain, background
upload, the share sheet and push registration.

One thing to test first: a voice recording is an `.m4a`, which iOS completes
only when recording stops. If the app is killed mid-recording (not merely
locked), the file may be unreadable. `lib/recorder.native.ts` says how to
switch to an uncompressed format that survives being cut off.
