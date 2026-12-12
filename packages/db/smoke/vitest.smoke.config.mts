import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The smoke runner (neon-move-plan.md, stage 5 build outline, row 5.6):
    // the smoke checks against a Neon branch, with that environment's own
    // key from an env file that is never committed (K11). Never in CI, never
    // against live: runner.neon.test.mts refuses first (target.mts).
    //   npm run test:smoke -w @mango/db
    root: import.meta.dirname,
    include: ["runner.neon.test.mts"],
    environment: "node",
    // The runner's results are its console lines: show them when it passes.
    silent: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
