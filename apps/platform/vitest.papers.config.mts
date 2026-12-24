import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // A production build of the app (tests/papers/built-app.papers.mts), so
    // not in the unit run. npm run test:papers-built.
    include: ["tests/papers/**/*.papers.mts"],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 900_000,
  },
});
