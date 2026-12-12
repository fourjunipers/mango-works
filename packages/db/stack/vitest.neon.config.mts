import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // PR 2f's proof on a real Neon branch (neon.proof.test.mts) and step
    // 5.4's check of the direct entry on a throwaway project
    // (direct.neon.test.mts): never in CI. Their keys and addresses come from
    // env files that are never committed. Each has its own script.
    root: import.meta.dirname,
    include: ["neon.proof.test.mts", "direct.neon.test.mts"],
    environment: "node",
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
