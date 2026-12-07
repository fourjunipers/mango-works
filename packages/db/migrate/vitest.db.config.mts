import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The migration runner against one plain Postgres 17 (MIGRATE_TEST_ADMIN_URL).
    // Each test makes a database of its own.
    root: import.meta.dirname,
    include: ["**/*.db.test.mts"],
    environment: "node",
    testTimeout: 60_000,
  },
});
