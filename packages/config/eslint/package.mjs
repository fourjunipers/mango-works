import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import {
  packagePatterns,
  pureCorePatterns,
  restrictedPropertiesRule,
} from "./boundaries.mjs";

/**
 * ESLint for a shared package in packages/<name>. TypeScript rules only, no
 * React or Next.js rules. `pure: true` also bans React, Next.js and Supabase
 * imports (packages/core). `.single()` and `.maybeSingle()` are refused
 * (`singleRowRule`), and so is any `.auth` (`authProperty`: sign-in goes
 * through @mango/db/auth); packages/db narrows both (its eslint.config.mjs).
 */
export function sharedPackage({ pure = false } = {}) {
  return [
    ...nextTs,
    prettier,
    {
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: pure
              ? [...packagePatterns, ...pureCorePatterns]
              : packagePatterns,
          },
        ],
        // Narrowed only in packages/db, which owns the helpers that replace them.
        "no-restricted-properties": restrictedPropertiesRule,
      },
    },
  ];
}
