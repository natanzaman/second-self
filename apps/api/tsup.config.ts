import { defineConfig } from "tsup";

// One file per process. The shared package is TypeScript source, so it is
// bundled in; everything from node_modules stays external.
export default defineConfig({
  entry: {
    server: "src/server.ts",
    worker: "src/worker.ts",
    migrate: "src/cli/migrate.ts",
    "rulebooks-sync": "src/cli/rulebooks-sync.ts",
    "pipeline-rerun": "src/cli/pipeline-rerun.ts",
    "speech-compare": "src/cli/speech-compare.ts",
    "backup-now": "src/cli/backup-now.ts",
    "backup-restore": "src/cli/backup-restore.ts",
  },
  format: "esm",
  target: "node22",
  platform: "node",
  clean: true,
  splitting: true,
  noExternal: ["@second-self/shared"],
});
