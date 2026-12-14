import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { configDefaults, defineConfig } from "vitest/config";
import { newStackEnv, onNewStack } from "@mango/db/testing";
import { DurationSequencer } from "./tests/db/shard-sequencer";
import { STACK_SKIPS } from "./tests/db/stack-skips";

// Database tests: run against the local Supabase stack (`npx supabase start`
// at the repo root). They create and remove their own tenants and users, so
// they don't depend on the demo seed. Separate from `npm test` so unit tests
// don't need Docker.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      // A marker package that throws outside a Server Component build. Tests
      // of server modules (lib/book-online.ts) run in plain Node.
      "server-only": fileURLToPath(
        new URL("./tests/server-only-stub.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["tests/db/**/*.test.ts"],
    // A file listed whole in tests/db/stack-skips.ts is not run on the new stack.
    exclude: [
      ...configDefaults.exclude,
      ...(onNewStack()
        ? STACK_SKIPS.filter((s) => s.test === "*").map(
            (s) => `tests/db/${s.file}`,
          )
        : []),
    ],
    environment: "node",
    // On the new stack (MW_DB_STACK=new) the API address and the two keys
    // are the proxy's and locally signed tokens, in place of .env.local's.
    env: {
      ...loadEnv("", process.cwd(), ""),
      ...(onNewStack() ? newStackEnv() : {}),
    },
    globalSetup: ["tests/db/global-setup.ts"],
    // The closed list of tests that need Supabase itself, skipped on the
    // new stack (tests/db/stack-skips.ts).
    setupFiles: ["tests/db/stack-skips-setup.ts"],
    testTimeout: 20_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    // CI's --shard splits the files by recorded duration (shard-weights.ts).
    sequence: { sequencer: DurationSequencer },
  },
});
