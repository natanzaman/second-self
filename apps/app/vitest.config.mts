import { defineConfig } from "vitest/config";

// Unit tests for the app's pure modules only (no React Native, no Expo
// runtime): logic that can be checked without a phone or a browser.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
