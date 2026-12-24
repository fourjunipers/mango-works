// packages/db's entries, and @supabase/*, kept where they belong
// (neon-move-plan.md, stage 5 build outline, rows 5.3, 5.4 and 5.5):
//
// - `mango-entries/price-writer-only`: `@mango/db/price-writer` (the 14
//   price-writing functions as `platform_server`) is imported only where
//   the rule's `allowed` option says: the platform app's lib/staff-booking.ts
//   and lib/order-calls.ts (eslint/next.mjs). Everywhere else in every app
//   and package it is refused. packages/db reaches its own file by a
//   relative path, which this rule does not read.
// - `mango-entries/scripts-only`: `@mango/db/direct` (the scripts' direct
//   connection, as `service_role`) and `@mango/db/script` (the scripts'
//   Supabase client with the service-role key) are refused in every file
//   that is not a script, a test, an e2e helper or a config file
//   (SCRIPT_FILES), in both apps and in packages/booking and packages/core.
//   (Until step 5.5 it covered the apps' app/, lib/ and components/ only:
//   Fable's note on PR 187.)
// - `mango-entries/testing-only`: `@mango/db/testing` and every subpath of
//   it (the database tests' harness, the test clients, the sign-in users,
//   the built apps) are refused everywhere but tests, e2e helpers and the
//   test runners' configs (TEST_FILES): never in runtime code, a build
//   config such as next.config.ts, or a script.
// - `mango-entries/supabase-only-in-db`: `@supabase/*` is refused in every
//   file of every app and package; packages/db, which owns the clients,
//   turns it off (root CLAUDE.md, the Neon rules; step 5.5).
// - `mango-entries/payment-provider-only`: a payment provider's own code
//   (`stripe` and its like, and anything inside packages/payments) is
//   refused in every file of every app and package, tests included:
//   `paymentsFor()` of `@mango/payments` is the only way to one. The pretend
//   provider (`@mango/payments/pretend`) is for TEST_FILES. packages/payments
//   turns it off.
//
// Each checks an import (a type import too), an export-from, a dynamic
// import and a require, by the module's source text; scripts-only and
// testing-only also catch a relative path into packages/db's folders. Custom rules, not
// no-restricted-imports entries, so an app's own block for that rule can't
// switch them off (flat config replaces a rule's options per block).
// Lint catches the ordinary spellings and mistakes; it cannot stop a path
// built at run time, which review must.

import { relative } from "node:path";

const PRICE_WRITER = /^@mango\/db\/price-writer\/?$/;
const SCRIPT_ENTRIES = /^@mango\/db\/(direct|script)\/?$/;
/** A relative path into packages/db/src/direct or src/script. */
const SCRIPT_PATHS = /^\.{1,2}\/(.*\/)?db\/src\/(direct|script)(\/|\.|$)/;
const TESTING_ENTRIES = /^@mango\/db\/testing(\/.*)?$/;
/** A relative path into packages/db/testing. */
const TESTING_PATHS = /^\.{1,2}\/(.*\/)?db\/testing(\/|$)/;
const SUPABASE = /^@supabase\//;
/** A payment provider's own library; a new provider's is added here. */
const PAYMENT_LIBRARIES = /^(stripe|omise)(\/|$)|^@stripe\//;
/** Into packages/payments past its entries, by name or by path. */
const PAYMENT_PATHS =
  /^(@mango\/|(\.\.\/)+(packages\/)?)payments\/(src|testing)(\/|$)/;
const PRETEND_PAYMENTS = /^@mango\/payments\/pretend\/?$/;

/**
 * Tests, e2e helpers and the test runners' configs, from a workspace's
 * folder. The repo's test runners are Vitest and Playwright, so their
 * configs are the only configs here (vitest.config.mts, vitest.db.config.mts,
 * playwright.config.ts, playwright.built.config.ts, and packages/db's
 * vitest.*.config.mts, where the rules are off anyway). A build config
 * (next.config.ts, eslint.config.mjs, postcss, tailwind) is runtime code to
 * these rules (coordinator's read of PR 190).
 */
export const TEST_FILES = [
  "tests/**",
  "e2e/**",
  "e2e-built/**",
  "**/*.test.*",
  "**/*.spec.*",
  "**/vitest*.config.*",
  "**/playwright*.config.*",
];

/** TEST_FILES and scripts: where the scripts' entries may be imported. */
export const SCRIPT_FILES = ["scripts/**", ...TEST_FILES];

/** The string a module source node holds, if it is a plain one. */
const sourceText = (node) =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : null;

/** Calls `check(node, source)` for every module source in the file. */
function sources(check) {
  return {
    ImportDeclaration: (node) => check(node, sourceText(node.source)),
    ExportNamedDeclaration: (node) =>
      node.source && check(node, sourceText(node.source)),
    ExportAllDeclaration: (node) => check(node, sourceText(node.source)),
    ImportExpression: (node) => check(node, sourceText(node.source)),
    CallExpression: (node) =>
      node.callee.type === "Identifier" &&
      node.callee.name === "require" &&
      check(node, sourceText(node.arguments[0])),
    // TypeScript's own: a type through import("…") (its string is
    // `source` in newer typescript-eslint, a TSLiteralType `argument` in
    // older), and `import x = require("…")`.
    TSImportType: (node) =>
      check(
        node,
        sourceText(node.source ?? node.argument?.literal ?? node.argument),
      ),
    TSImportEqualsDeclaration: (node) =>
      node.moduleReference.type === "TSExternalModuleReference" &&
      check(node, sourceText(node.moduleReference.expression)),
  };
}

/** The file's path from the linted project's folder, with forward slashes. */
const fileOf = (context) =>
  relative(
    context.cwd ?? context.getCwd(),
    context.filename ?? context.getFilename(),
  ).replace(/\\/g, "/");

const priceWriterOnly = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Import @mango/db/price-writer only from the files allowed (the platform's lib/staff-booking.ts and lib/order-calls.ts)",
    },
    messages: {
      priceWriter:
        "@mango/db/price-writer (the 14 price-writing functions as platform_server) is imported only by the platform's lib/staff-booking.ts and lib/order-calls.ts: call those (neon-move-plan.md, row 5.3).",
    },
    schema: [
      {
        type: "object",
        properties: { allowed: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { allowed = [] } = context.options[0] ?? {};
    if (allowed.includes(fileOf(context))) return {};
    return sources((node, source) => {
      if (typeof source === "string" && PRICE_WRITER.test(source))
        context.report({ node, messageId: "priceWriter" });
    });
  },
};

const scriptsOnly = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep @mango/db/direct and @mango/db/script in scripts and tests",
    },
    messages: {
      scriptEntry:
        "{{source}} is for scripts and tests only (a direct database connection or the service-role key), never runtime code (neon-move-plan.md, rows 5.4 and 5.5).",
    },
    schema: [],
  },
  create(context) {
    return sources((node, source) => {
      if (
        typeof source === "string" &&
        (SCRIPT_ENTRIES.test(source) || SCRIPT_PATHS.test(source))
      )
        context.report({ node, messageId: "scriptEntry", data: { source } });
    });
  },
};

const testingOnly = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep @mango/db/testing (and its subpaths) in tests, e2e helpers and test configs",
    },
    messages: {
      testingEntry:
        "{{source}} is packages/db's test harness: tests, e2e helpers and test configs only, never runtime code or a script (neon-move-plan.md, row 5.5).",
    },
    schema: [],
  },
  create(context) {
    return sources((node, source) => {
      if (
        typeof source === "string" &&
        (TESTING_ENTRIES.test(source) || TESTING_PATHS.test(source))
      )
        context.report({ node, messageId: "testingEntry", data: { source } });
    });
  },
};

const supabaseOnlyInDb = {
  meta: {
    type: "problem",
    docs: {
      description: "Import @supabase/* only in packages/db",
    },
    messages: {
      supabase:
        "{{source}}: database clients and their types come from @mango/db (types, testing/clients, script), never @supabase/* outside packages/db (root CLAUDE.md, the Neon rules; neon-move-plan.md, row 5.5).",
    },
    schema: [],
  },
  create(context) {
    return sources((node, source) => {
      if (typeof source === "string" && SUPABASE.test(source))
        context.report({ node, messageId: "supabase", data: { source } });
    });
  },
};

const paymentProviderOnly = {
  meta: {
    type: "problem",
    docs: {
      description: "Keep a payment provider's code in packages/payments",
    },
    messages: {
      provider:
        "{{source}}: a payment provider's code stays in packages/payments. Call paymentsFor() from @mango/payments.",
      pretend:
        "{{source}}: the pretend payment provider is for tests. Runtime code calls paymentsFor() from @mango/payments.",
    },
    schema: [
      {
        type: "object",
        properties: { pretend: { type: "boolean" } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { pretend = false } = context.options[0] ?? {};
    return sources((node, source) => {
      if (typeof source !== "string") return;
      if (PAYMENT_LIBRARIES.test(source) || PAYMENT_PATHS.test(source))
        context.report({ node, messageId: "provider", data: { source } });
      else if (!pretend && PRETEND_PAYMENTS.test(source))
        context.report({ node, messageId: "pretend", data: { source } });
    });
  },
};

export const entriesPlugin = {
  meta: { name: "mango-entries" },
  rules: {
    "price-writer-only": priceWriterOnly,
    "scripts-only": scriptsOnly,
    "testing-only": testingOnly,
    "supabase-only-in-db": supabaseOnlyInDb,
    "payment-provider-only": paymentProviderOnly,
  },
};

/**
 * The blocks every workspace gets: `price-writer-only` on everywhere, with
 * `allowed` (paths from the workspace's folder) the files that may import
 * it; `supabase-only-in-db` on everywhere; `scripts-only` everywhere but
 * SCRIPT_FILES; `testing-only` everywhere but TEST_FILES. packages/db
 * turns those three off (its eslint.config.mjs). `payment-provider-only` on
 * everywhere, TEST_FILES allowed the pretend provider; packages/payments
 * turns it off.
 */
export function entriesRuleBlocks({ allowed = [] } = {}) {
  return [
    {
      plugins: { "mango-entries": entriesPlugin },
      rules: {
        "mango-entries/price-writer-only": ["error", { allowed }],
        "mango-entries/supabase-only-in-db": "error",
        "mango-entries/payment-provider-only": "error",
      },
    },
    {
      files: TEST_FILES,
      rules: {
        "mango-entries/payment-provider-only": ["error", { pretend: true }],
      },
    },
    { ignores: SCRIPT_FILES, rules: { "mango-entries/scripts-only": "error" } },
    { ignores: TEST_FILES, rules: { "mango-entries/testing-only": "error" } },
  ];
}
