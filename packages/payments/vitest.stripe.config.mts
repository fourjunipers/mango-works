import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const withAPerson = process.env.STRIPE_TRIAL_WITH_A_PERSON === "yes";

/** `npm run test:stripe`: Stripe's own test mode (tests/stripe/test-mode.ts). */
export default defineConfig({
  resolve: {
    alias: {
      "server-only": fileURLToPath(
        new URL("./tests/server-only-stub.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["tests/stripe/test-mode.run.ts"],
    environment: "node",
    // Names every test that is skipped, with the reason.
    reporters: ["verbose"],
    testTimeout: withAPerson ? 30 * 60_000 : 60_000,
  },
});
