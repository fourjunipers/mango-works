import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // PR 2f's proof on a real Neon branch (neon.proof.test.mts): never in CI.
    // Its keys come from an env file that is never committed.
    root: import.meta.dirname,
    include: ["neon.proof.test.mts"],
    environment: "node",
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
