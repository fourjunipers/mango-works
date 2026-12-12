import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The unit tests, with no database. The migration runner's database tests
    // (migrate/*.db.test.mts) run on their own: npm run test:migrate.
    include: [
      "src/**/*.test.ts",
      "migrate/**/*.test.mts",
      "baseline/**/*.test.mts",
      "testing/**/*.test.mts",
      // The user-removal script (step 4.6).
      "users/**/*.test.mts",
      // The public key set's build step and the key scripts (§8b.9 row 4.1).
      "jwks/**/*.test.mts",
      // The LINE provider script (step 5.5): its targets and arguments.
      "scripts/**/*.test.mts",
    ],
    // The served key set needs two app builds: npm run test:jwks-served.
    exclude: ["migrate/**/*.db.test.mts", "jwks/**/*.build.test.mts"],
    environment: "node",
  },
});
