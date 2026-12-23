import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The migration runner against one plain Postgres 17 (MIGRATE_TEST_ADMIN_URL).
    // Each test makes a database of its own.
    root: import.meta.dirname,
    include: ["**/*.db.test.mts"],
    environment: "node",
    testTimeout: 60_000,
    // One file at a time: databases are each test's own, but roles belong to
    // the whole server. runner.db.test.mts makes the role supabase_admin for
    // a moment, and another file's run would refuse the server as Supabase's.
    fileParallelism: false,
  },
});
