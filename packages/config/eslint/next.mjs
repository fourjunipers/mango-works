import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import { globalIgnores } from "eslint/config";
import {
  appImportPatterns,
  pagedReads,
  restrictedPropertiesRule,
  singleRowRule,
} from "./boundaries.mjs";
import { entriesRuleBlocks } from "./entries.mjs";
import { signerRuleBlock } from "./signer.mjs";
import { checkServiceKeyAllowed } from "./service-key.mjs";

/**
 * ESLint for a Next.js app in apps/<app>. Spread it into the app's
 * eslint.config.mjs and add app rules after it. No file imports
 * @supabase/* (`mango-entries/supabase-only-in-db`, entries.mjs; since
 * Neon step 5.5 with no exception).
 *
 * `authAllowed`: the app's test helpers, e2e helpers and scripts that still
 * reach a client's `.auth` (Auth admin calls, signing in a test user). A
 * short named list, never a folder; every other file goes through
 * @mango/db/auth (`authProperty` in boundaries.mjs).
 *
 * `priceWriterAllowed`: the app's files that may import
 * @mango/db/price-writer (entries.mjs): the platform's two callers of the
 * 14 price-writing functions. Every other file is refused. @mango/db/direct
 * and @mango/db/script are for scripts and tests, @mango/db/testing* for
 * tests, e2e helpers and test configs (entries.mjs).
 *
 * `serviceKeyAllowed`: the app's test helpers, e2e helpers and scripts that
 * name SUPABASE_SERVICE_ROLE_KEY (`mango/service-role-key-only`, issue
 * #277). One file per entry, never a folder or a glob, and never a runtime
 * file (checkServiceKeyAllowed() throws). Every other file is refused.
 */
export function nextApp(
  app,
  { authAllowed = [], priceWriterAllowed = [], serviceKeyAllowed = [] } = {},
) {
  checkServiceKeyAllowed(serviceKeyAllowed);
  return [
    ...nextVitals,
    ...nextTs,
    prettier,
    {
      rules: {
        "no-restricted-imports": [
          "error",
          { patterns: appImportPatterns(app) },
        ],
        "no-restricted-properties": restrictedPropertiesRule,
        // allPages() and keysetPages() ask for the exact count (boundaries.mjs).
        "no-restricted-syntax": ["error", ...pagedReads],
      },
    },
    // The signing key and signing stay in packages/db's signer (signer.mjs),
    // with no per-app exception.
    signerRuleBlock,
    ...entriesRuleBlocks({ allowed: priceWriterAllowed }),
    ...(authAllowed.length
      ? [
          {
            files: authAllowed,
            rules: { "no-restricted-properties": singleRowRule },
          },
        ]
      : []),
    ...(serviceKeyAllowed.length
      ? [
          {
            // Named, so a test can find each app's list as the app has it
            // (packages/db/src/service-key-eslint.test.ts, issue #284 F).
            name: "mango/service-key-allowed",
            files: serviceKeyAllowed,
            rules: {
              "mango/service-role-key-only": ["error", { key: false }],
            },
          },
        ]
      : []),
    globalIgnores([
      // Default ignores of eslint-config-next:
      ".next/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
      "playwright-report/**",
      "test-results/**",
    ]),
  ];
}
