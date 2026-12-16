import { defineConfig } from "eslint/config";
import { nextApp } from "@mango/config/eslint/next";
import { pagedReads } from "@mango/config/eslint/boundaries";

/**
 * One pricer (docs/products-redesign.md §9.9): every price is worked out by
 * quote() in @mango/core. Nothing in this app may multiply, divide or take a
 * remainder of money, so there can never be a second code path that
 * produces a price. Adding and comparing amounts is fine; turning minor
 * units into a display string is lib/money.ts's job alone.
 */
const moneyName =
  "/(price|amount|deposit|vat|tax|discount|subtotal|total|charge|fee|cost)/i";
const arithmetic = "/^(\\*|\\/|%|\\*\\*)$/";
const message =
  "Money is priced in @mango/core (quote) only: no multiplying, dividing or remainders of amounts in the app.";
const onePricer = {
  files: ["app/**", "components/**", "lib/**"],
  // Tests may work an expected figure out by hand.
  ignores: ["**/*.test.ts", "**/*.test.tsx", "lib/money.ts"],
  rules: {
    "no-restricted-syntax": [
      "error",
      {
        selector: `BinaryExpression[operator=${arithmetic}] > Identifier[name=${moneyName}]`,
        message,
      },
      {
        selector: `BinaryExpression[operator=${arithmetic}] > MemberExpression > Identifier.property[name=${moneyName}]`,
        message,
      },
      {
        selector: `AssignmentExpression[operator=/^(\\*|\\/|%)=$/] > Identifier.left[name=${moneyName}]`,
        message,
      },
      // Not pricing, but the same rule (a second entry for it would replace
      // this one): every allPages() and keysetPages() call asks for the
      // exact count (@mango/config/eslint/boundaries, issue 221).
      ...pagedReads,
    ],
  },
};

/**
 * Files that may reach a client's `.auth` (Auth admin calls, signing in a
 * test user). Everything else signs in through @mango/db/auth (root
 * CLAUDE.md, the Neon rules). Test and e2e helpers and scripts only.
 */
const authAllowed = [
  "tests/db/helpers.ts",
  "tests/db/security-audit.test.ts",
  "e2e/shop-settings.ts",
  "scripts/seed.mts",
  "scripts/load-bsr-pricing.mts",
];

/**
 * Files that may name SUPABASE_SERVICE_ROLE_KEY (issue #277): test and e2e
 * helpers and scripts, by name. Every other file, every runtime file among
 * them, is refused (`mango/service-role-key-only`).
 */
const serviceKeyAllowed = [
  "tests/db/helpers.ts",
  "tests/db/booking-rules.test.ts",
  "e2e/shop-settings.ts",
  "scripts/seed.mts",
];

/**
 * The two callers of the 14 price-writing functions (neon-move-plan.md,
 * row 5.3): only they import @mango/db/price-writer.
 */
const priceWriterAllowed = ["lib/staff-booking.ts", "lib/order-calls.ts"];

// Next.js rules, Prettier, "never import from another app", no @supabase/*
// anywhere (entries.mjs), sign-in only through @mango/db/auth, the price writer's two callers, and
// one pricer.
export default defineConfig([
  ...nextApp("platform", {
    authAllowed,
    priceWriterAllowed,
    serviceKeyAllowed,
  }),
  onePricer,
]);
