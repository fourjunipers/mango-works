import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The new stack (stack/compose.yaml) with the bootstrap run: MW_STACK_DB_URL
    // (its postgres address) and MW_STACK_REST_URL (its PostgREST).
    root: import.meta.dirname,
    include: ["**/*.stack.test.mts"],
    environment: "node",
    testTimeout: 60_000,
    // The PostgREST and types files both load the baseline into the stack's
    // own database: one file at a time, so they never race to load it.
    fileParallelism: false,
  },
});
