// Two of packages/db's entries, kept where they belong (neon-move-plan.md,
// stage 5 build outline, rows 5.3 and 5.4):
//
// - `mango-entries/price-writer-only`: `@mango/db/price-writer` (the 14
//   price-writing functions as `platform_server`) is imported only where
//   the rule's `allowed` option says: the platform app's lib/staff-booking.ts
//   and lib/order-calls.ts (eslint/next.mjs). Everywhere else in every app
//   and package it is refused. packages/db reaches its own file by a
//   relative path, which this rule does not read.
// - `mango-entries/scripts-only`: `@mango/db/direct` (the scripts' direct
//   connection, as `service_role`) and `@mango/db/script` (the scripts'
//   Supabase client with the service-role key) are refused in the files a
//   config block turns it on for: both apps' app/, lib/ and components/.
//
// Each checks an import (a type import too), an export-from, a dynamic
// import and a require, by the module's source text. Custom rules, not
// no-restricted-imports entries, so an app's own block for that rule can't
// switch them off (flat config replaces a rule's options per block).
// Lint catches the ordinary spellings and mistakes; it cannot stop a path
// built at run time, which review must.

import { relative } from "node:path";

const PRICE_WRITER = /^@mango\/db\/price-writer\/?$/;
const SCRIPT_ENTRIES = /^@mango\/db\/(direct|script)\/?$/;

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
        "Keep @mango/db/direct and @mango/db/script out of the apps' app/, lib/ and components/",
    },
    messages: {
      scriptEntry:
        "{{source}} is for scripts only (a direct database connection or the service-role key), never an app's app/, lib/ or components/ (neon-move-plan.md, row 5.4).",
    },
    schema: [],
  },
  create(context) {
    return sources((node, source) => {
      if (typeof source === "string" && SCRIPT_ENTRIES.test(source))
        context.report({ node, messageId: "scriptEntry", data: { source } });
    });
  },
};

export const entriesPlugin = {
  meta: { name: "mango-entries" },
  rules: {
    "price-writer-only": priceWriterOnly,
    "scripts-only": scriptsOnly,
  },
};

/**
 * The blocks every workspace gets: `price-writer-only` on everywhere, with
 * `allowed` (paths from the workspace's folder) the files that may import
 * it; `scripts-only` on in `scriptsOnlyIn` (globs).
 */
export function entriesRuleBlocks({ allowed = [], scriptsOnlyIn = [] } = {}) {
  return [
    {
      plugins: { "mango-entries": entriesPlugin },
      rules: {
        "mango-entries/price-writer-only": ["error", { allowed }],
      },
    },
    ...(scriptsOnlyIn.length
      ? [
          {
            files: scriptsOnlyIn,
            rules: { "mango-entries/scripts-only": "error" },
          },
        ]
      : []),
  ];
}
