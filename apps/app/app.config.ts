import type { ConfigContext, ExpoConfig } from "expo/config";

// One codebase, two products: the iPhone app (built with EAS, installed through
// TestFlight) and the web app (exported to dist/ and served by the API).
//
// After `eas init`, put the project id it prints in EAS_PROJECT_ID (or paste it
// below): EAS cannot write into a TypeScript config for you.
const EAS_PROJECT_ID = process.env.EAS_PROJECT_ID ?? "";

const MICROPHONE = "Second Self records your voice only while you are making a journal entry.";
const CAMERA = "Second Self uses the camera to photograph journal pages and to film entries.";
const PHOTOS = "Second Self reads the photos and videos you choose to import into your journal.";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "Second Self",
  slug: "second-self",
  scheme: "secondself",
  version: "0.1.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: "com.natanzaman.secondself",
    supportsTablet: false,
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      // Lets a development build reach an API on your own network over http.
      // Anything that is not local still requires https.
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    },
  },
  android: {
    package: "com.natanzaman.secondself",
    adaptiveIcon: { backgroundColor: "#1a2142", foregroundImage: "./assets/adaptive-icon.png" },
  },
  web: {
    bundler: "metro",
    output: "single",
    favicon: "./assets/favicon.png",
  },
  plugins: [
    "expo-router",
    [
      "expo-splash-screen",
      {
        image: "./assets/splash-icon.png",
        imageWidth: 160,
        resizeMode: "contain",
        // The default look's paper (Afterhours), light and dark alike: a new phone opens on that look.
        backgroundColor: "#141016",
        dark: { image: "./assets/splash-icon.png", backgroundColor: "#141016" },
      },
    ],
    [
      "expo-audio",
      {
        microphonePermission: MICROPHONE,
        // A walk-and-talk session keeps recording with the phone locked.
        enableBackgroundRecording: true,
        enableBackgroundPlayback: false,
      },
    ],
    [
      "expo-camera",
      { cameraPermission: CAMERA, microphonePermission: MICROPHONE, recordAudioAndroid: true, barcodeScannerEnabled: false },
    ],
    ["expo-image-picker", { photosPermission: PHOTOS, cameraPermission: CAMERA, microphonePermission: MICROPHONE }],
    "expo-video",
    // The session token is kept in the Keychain without a Face ID prompt.
    ["expo-secure-store", { faceIDPermission: false }],
    "expo-notifications",
    "expo-sharing",
    "expo-font",
    "@react-native-community/datetimepicker",
  ],
  experiments: { typedRoutes: true },
  extra: {
    ...config.extra,
    eas: EAS_PROJECT_ID ? { projectId: EAS_PROJECT_ID } : undefined,
  },
});
