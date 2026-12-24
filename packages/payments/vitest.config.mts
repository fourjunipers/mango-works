import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // A marker package that throws outside a Server Component build.
      "server-only": fileURLToPath(
        new URL("./testing/server-only-stub.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // Without a place that isn't live the pretend provider refuses to run
    // (src/site.ts).
    env: { PAYMENTS_ENVIRONMENT: "test" },
  },
});
