import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import { globalIgnores } from "eslint/config";
import {
  appImportPatterns,
  restrictedPropertiesRule,
  singleRowRule,
  supabasePatterns,
} from "./boundaries.mjs";
import { entriesRuleBlocks } from "./entries.mjs";
import { signerRuleBlock } from "./signer.mjs";

/**
 * ESLint for a Next.js app in apps/<app>. Spread it into the app's
 * eslint.config.mjs and add app rules after it.
 *
 * `supabaseAllowed`: the app's files that still import @supabase/*
 * themselves (docs/PROGRESS.md lists them). Every other file is refused.
 *
 * `authAllowed`: the app's test helpers, e2e helpers and scripts that still
 * reach a client's `.auth` (Auth admin calls, signing in a test user). A
 * short named list, never a folder; every other file goes through
 * @mango/db/auth (`authProperty` in boundaries.mjs).
 *
 * `priceWriterAllowed`: the app's files that may import
 * @mango/db/price-writer (entries.mjs): the platform's two callers of the
 * 14 price-writing functions. Every other file is refused, and both apps'
 * app/, lib/ and components/ are refused @mango/db/direct and
 * @mango/db/script (scripts only).
 */
export function nextApp(
  app,
  { supabaseAllowed = [], authAllowed = [], priceWriterAllowed = [] } = {},
) {
  return [
    ...nextVitals,
    ...nextTs,
    prettier,
    {
      rules: {
        "no-restricted-imports": [
          "error",
          { patterns: [...appImportPatterns(app), ...supabasePatterns] },
        ],
        "no-restricted-properties": restrictedPropertiesRule,
      },
    },
    // The signing key and signing stay in packages/db's signer (signer.mjs),
    // with no per-app exception.
    signerRuleBlock,
    ...entriesRuleBlocks({
      allowed: priceWriterAllowed,
      scriptsOnlyIn: ["app/**", "lib/**", "components/**"],
    }),
    ...(authAllowed.length
      ? [
          {
            files: authAllowed,
            rules: { "no-restricted-properties": singleRowRule },
          },
        ]
      : []),
    ...(supabaseAllowed.length
      ? [
          {
            files: supabaseAllowed,
            rules: {
              "no-restricted-imports": [
                "error",
                { patterns: appImportPatterns(app) },
              ],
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
