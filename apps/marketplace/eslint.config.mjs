import { defineConfig } from "eslint/config";
import { nextApp } from "@mango/config/eslint/next";
import { appImportPatterns } from "@mango/config/eslint/boundaries";

/**
 * Files that may reach a client's `.auth` (Auth admin calls, signing in a
 * test user). Everything else signs in through @mango/db/auth (root
 * CLAUDE.md, the Neon rules). Test helpers and scripts only.
 */
const authAllowed = ["tests/db/helpers.ts"];

/**
 * Files that may name SUPABASE_SERVICE_ROLE_KEY (issue #277): the database
 * tests' helper and the two photo-delete unit tests, by name. Every other
 * file, every runtime file among them, is refused
 * (`mango/service-role-key-only`).
 */
const serviceKeyAllowed = [
  "tests/db/helpers.ts",
  "app/admin/photo-delete.test.ts",
  "app/vendor/actions/photo-delete.test.ts",
];

const eslintConfig = defineConfig([
  // Next.js rules, Prettier, "never import from another app", no
  // @supabase/* anywhere (entries.mjs), and sign-in only through
  // @mango/db/auth.
  ...nextApp("marketplace", { authAllowed, serviceKeyAllowed }),
  // Marketplace rule (docs/INTEGRATION.md): customer pages, components and
  // API routes reach shop data only through "@/lib/data", never a database
  // client, so the Mango Works API can replace it without UI changes.
  {
    files: [
      "app/(customer)/**",
      "app/api/**",
      "components/customer/**",
      "lib/search.ts",
      "lib/marketplace-search.ts",
    ],
    // Customer accounts and sign-in are the marketplace's own data.
    ignores: ["app/(customer)/*/account/**", "app/(customer)/*/login/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            // Repeated here because this block replaces the app-wide option.
            ...appImportPatterns("marketplace"),
            {
              group: ["@mango/db", "@mango/db/*", "@/lib/data/current-db"],
              message:
                "Use @/lib/data for shop data (see docs/INTEGRATION.md).",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
