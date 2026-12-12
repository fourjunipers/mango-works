import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import {
  packagePatterns,
  pureCorePatterns,
  restrictedPropertiesRule,
} from "./boundaries.mjs";
import { entriesRuleBlocks } from "./entries.mjs";
import { signerRuleBlock } from "./signer.mjs";

/**
 * ESLint for a shared package in packages/<name>. TypeScript rules only, no
 * React or Next.js rules. `pure: true` also bans React, Next.js and database
 * imports (packages/core). @supabase/* is refused in every package but
 * packages/db (entries.mjs, `supabase-only-in-db`). `.single()` and `.maybeSingle()` are refused
 * (`singleRowRule`), and so is any `.auth` (`authProperty`: sign-in goes
 * through @mango/db/auth); packages/db narrows both (its eslint.config.mjs).
 * `mango/signer-only` keeps the signing key and signing in the signer
 * (signer.mjs); packages/db turns its parts off where they belong. No
 * package imports @mango/db/price-writer (entries.mjs): only the
 * platform's two callers do. @mango/db/direct, /script and /testing* stay
 * out of a package's runtime code (entries.mjs).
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
    signerRuleBlock,
    ...entriesRuleBlocks(),
  ];
}
