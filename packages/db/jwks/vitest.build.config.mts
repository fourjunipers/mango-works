import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The key set as each app serves it once built (served.build.test.mts):
    // two production builds, so not in the unit run. npm run test:jwks-served.
    root: import.meta.dirname,
    include: ["**/*.build.test.mts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 600_000,
    // One build at a time.
    fileParallelism: false,
  },
});
