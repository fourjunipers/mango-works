import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Both apps built and served against the local new stack with the switch
    // on (Neon move step 5.2; testing/built-app.mts): two production builds,
    // so not in the unit run. npm run test:built-apps -w @mango/db, with the
    // stack up and every migration loaded (MW_STACK_* as for its tests).
    root: import.meta.dirname,
    include: ["**/*.built.test.mts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 900_000,
    // One build at a time: both use the stack's proxy port.
    fileParallelism: false,
  },
});
