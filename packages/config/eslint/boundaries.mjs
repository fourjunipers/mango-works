// Monorepo import boundaries (docs/platform/SPEC.md › Repository and database).
// Each entry is a `no-restricted-imports` pattern object.

const APPS = ["marketplace", "platform"];

/** Patterns that stop code from importing an app (by package name or path). */
export function appImportPatterns(allowedApp) {
  return APPS.filter((app) => app !== allowedApp).map((app) => ({
    regex: `^(@mango/${app}(/.*)?|(\.\./)+(apps/)?${app}(/.*)?|.*/apps/${app}(/.*)?)$`,
    message: `Apps never import from another app (here: ${app}). Move shared code to packages/.`,
  }));
}

/**
 * Apps never import @supabase/* themselves (root CLAUDE.md, the Neon
 * rules): their client comes from @mango/db. Type-only imports count too.
 * The files that still do are listed in docs/PROGRESS.md and allowed by
 * each app's `supabaseAllowed` (eslint/next.mjs); don't add to them.
 */
export const supabasePatterns = [
  {
    group: ["@supabase/*"],
    message:
      "Apps get their database client from @mango/db, never @supabase/* (root CLAUDE.md, the Neon rules).",
  },
];

/**
 * `.single()` and `.maybeSingle()` are refused outside packages/db (root
 * CLAUDE.md, the Neon rules): on Neon's Data API they give no error when zero
 * or several rows match. Use `exactlyOne()` / `atMostOne()` from
 * `@mango/db/rows`, which count the rows themselves. A `no-restricted-properties`
 * rule, so it doesn't clash with the apps' own `no-restricted-syntax`.
 *
 * `singleRowRule` is the ban alone, for the files allowed `.auth` (below);
 * everywhere else gets `restrictedPropertiesRule`, which holds both bans.
 * An app config block that sets `no-restricted-properties` itself must spread
 * that back in (`"no-restricted-properties": [...restrictedPropertiesRule,
 * { ...yours }]`): flat config replaces a rule's options for the files that
 * block matches, it doesn't merge them, so the bans would silently stop there.
 */
const singleRowProperties = ["single", "maybeSingle"].map((property) => ({
  property,
  message: `Use ${property === "single" ? "exactlyOne()" : "atMostOne()"} from @mango/db/rows, never .${property}() (root CLAUDE.md, the Neon rules).`,
}));

export const singleRowRule = ["error", ...singleRowProperties];

/**
 * Sign-in goes through one helper (root CLAUDE.md, the Neon rules):
 * `@mango/db/auth/browser`, `/server` and `/proxy`. Any reach into a
 * client's `.auth` (a call, `["auth"]`, or `const { auth } = ...`) is refused
 * outside packages/db/src/auth, so no sign-in, session, "who is this" or
 * Auth admin call can go around it. The exceptions are each app's short
 * `authAllowed` list (test and e2e helpers, scripts; eslint/next.mjs).
 */
export const authProperty = {
  property: "auth",
  message:
    'Sign-in, sessions and "who is this" go through @mango/db/auth (browser, server, proxy), never a client\'s .auth (root CLAUDE.md, the Neon rules).',
};

/** Both bans: `.single()` / `.maybeSingle()` and `.auth`. */
export const restrictedPropertiesRule = [
  "error",
  ...singleRowProperties,
  authProperty,
];

/** packages/core is pure TypeScript: no React, Next.js or Supabase. */
export const pureCorePatterns = [
  {
    group: [
      "react",
      "react/*",
      "react-dom",
      "react-dom/*",
      "next",
      "next/*",
      "server-only",
    ],
    message: "packages/core is pure TypeScript: no React or Next.js.",
  },
  {
    group: ["@supabase/*", "@mango/db", "@mango/db/*"],
    message: "packages/core is pure TypeScript: no Supabase or database code.",
  },
];

/** Packages never import from an app or use an app's "@/..." alias. */
export const packagePatterns = [
  ...appImportPatterns(null),
  {
    group: ["@/*"],
    message: "Packages can't use an app's @/ alias. Import from packages only.",
  },
];
