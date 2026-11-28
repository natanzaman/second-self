import { defineConfig } from "vitest/config";

// Tests run against a real Postgres (TEST_DATABASE_URL, or the default in
// src/config.ts), one file at a time because they share that database.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/support/global-setup.ts"],
    setupFiles: ["test/support/setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: { NODE_ENV: "test" },
  },
});
