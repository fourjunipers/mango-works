// `mango/signer-only` (docs/platform/neon-move-plan.md §8b.7, §8b.9 row 4.1):
// the key that every Data API token is signed with is kept in one place.
//
// - keyVariables: MW_JWT_PRIVATE_KEY and MW_JWKS are named only in the signer
//   (packages/db/src/signer). Any identifier, property, destructured name or
//   string with either name is refused elsewhere, however it is read.
// - signing: node:crypto's signing is used only in the signer and in the
//   any-claims test helper (packages/db/testing/forge.mts): createSign,
//   sign, createPrivateKey, generateKeyPair(Sync), webcrypto, and Web
//   Crypto's `crypto.subtle`. Named imports, a default or namespace import,
//   or require() followed by one of those members. Hashing, HMAC, random
//   numbers and timingSafeEqual are left alone (no Data API verifier takes
//   an HMAC token: the stacks trust only our ES256 keys).
// - forge: the any-claims test helper (packages/db/testing/forge.mts) is
//   imported by packages/db's own tests and testing/ only, never by an app,
//   another package or the signer.
// - internals: outside packages/db, no import, export-from, dynamic import
//   or require reaches the signer's core (src/signer/core), the key parser
//   (src/signer/keys) or the checked-session mark (src/auth/checked), and no
//   source names an @mango/db/src/ deep path. A relative source is resolved
//   against the file and compared as a path; every source is also matched
//   as text (any ../, with or without an extension, backslashes), so a
//   detour or a node_modules spelling is caught too. The package's exports
//   (@mango/db/signer, @mango/db/auth/server) are the only way in. Files in
//   packages/db are left alone by the rule itself, not by a config block.
// - signing also covers a destructure of the module (`const { createSign }
//   = c`, `= await import("node:crypto")`), a dynamic import's member, and
//   Web Crypto by any spelling (`globalThis["crypto"].subtle`,
//   `const { subtle } = crypto`).
//
// Lint catches the ordinary spellings and mistakes; it cannot stop deliberate
// evasion (a path built at run time, an alias, a query suffix), which review
// must.
//
// A custom rule, not a no-restricted-imports or no-restricted-syntax entry,
// so it can't be switched off by an app's own block for those rules (flat
// config replaces a rule's options per block; it doesn't merge them).
// packages/db/eslint.config.mjs turns each part off where it belongs.

import { dirname, isAbsolute, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serviceRoleKeyOnly } from "./service-key.mjs";

const KEY_NAMES = new Set(["MW_JWT_PRIVATE_KEY", "MW_JWKS"]);
const SIGNING = new Set([
  "createSign",
  "sign",
  "createPrivateKey",
  "generateKeyPair",
  "generateKeyPairSync",
  "webcrypto",
  "subtle",
]);
const CRYPTO = new Set(["crypto", "node:crypto"]);
/** Web Crypto's members that sign; reached from the global `crypto`. */
const WEB_SIGNING = new Set(["subtle", "webcrypto"]);
const FORGE = /(^|\/)testing\/forge(\.m?[jt]s)?$/;
const FORGE_PACKAGE = /^@mango\/db\/testing\/forge/;

// packages/db, found from this file (packages/config/eslint/signer.mjs).
const DB_ROOT = normal(fileURLToPath(new URL("../../db/", import.meta.url)));
const INTERNAL_FILES = [
  "src/signer/core",
  "src/signer/keys",
  "src/auth/checked",
];
const INTERNAL_TEXT =
  /(^|\/)db\/src\/(signer\/(core|keys)|auth\/checked)(\.(m|c)?[jt]sx?)?\/?$/;
const DEEP_SRC = /(^|\/)@mango\/db\/src(\/|$)/;
const EXTENSION = /\.(m|c)?[jt]sx?$/;

/** A path with forward slashes, lower case on Windows (its paths ignore case). */
function normal(path) {
  const p = path.replace(/\\/g, "/");
  return process.platform === "win32" ? p.toLowerCase() : p;
}

/** Whether a module source reaches one of the signer's internals. */
function reachesInternals(source, filename) {
  const text = normal(source);
  if (DEEP_SRC.test(text) || INTERNAL_TEXT.test(posix.normalize(text)))
    return true;
  if (!text.startsWith(".") || !isAbsolute(filename)) return false;
  const target = normal(resolve(dirname(filename), source.replace(/\\/g, "/")))
    .replace(/\/$/, "")
    .replace(EXTENSION, "");
  return INTERNAL_FILES.some((f) => target === DB_ROOT + f);
}

const messages = {
  keyVariable:
    "{{name}} is read only in the signer (packages/db/src/signer): the key is kept in one place (neon-move-plan.md §8b.7).",
  signing:
    "node:crypto's {{name}} is used only in the signer (packages/db/src/signer) and packages/db/testing/forge.mts: nothing else signs (neon-move-plan.md §8b.9 row 4.1).",
  forge:
    "packages/db/testing/forge.mts signs any claims: only packages/db's own tests may import it (neon-move-plan.md §8b.9 row 4.1).",
  internals:
    "{{name}} reaches packages/db's internals (the signer's core, the key parser, the checked-session mark, or an @mango/db/src/ path): use the package's exports (@mango/db/signer, @mango/db/auth/server) (neon-move-plan.md §8b.9 row 4.1).",
};

/** The text of a string: a quoted literal, or a template literal with no ${}. */
const stringOf = (node) =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : null;

/** An identifier's name, or a string's text (quoted or in backticks). */
const nameOf = (node) =>
  node?.type === "Identifier" ? node.name : stringOf(node);

const signerOnly = {
  meta: {
    type: "problem",
    docs: { description: "Keep the signing key and signing in the signer" },
    messages,
    schema: [
      {
        type: "object",
        properties: {
          keyVariables: { type: "boolean" },
          signing: { type: "boolean" },
          forge: { type: "boolean" },
          internals: { type: "boolean" },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const {
      keyVariables = true,
      signing = true,
      forge = true,
      internals: internalsOption = true,
    } = context.options[0] ?? {};
    const filename = context.filename ?? context.getFilename();
    const inDb = isAbsolute(filename) && normal(filename).startsWith(DB_ROOT);
    const internals = internalsOption && !inDb;
    /** Local names bound to the whole crypto module (default, namespace, require). */
    const modules = new Set();

    const report = (node, messageId, name) =>
      context.report({ node, messageId, data: { name } });

    const checkSource = (node, source) => {
      if (typeof source !== "string") return;
      const text = normal(source);
      if (forge && (FORGE.test(text) || FORGE_PACKAGE.test(text)))
        report(node, "forge", source);
      if (internals && reachesInternals(source, filename))
        report(node, "internals", source);
    };

    /** A string that is a module source: checked there, by checkSource. */
    const isSource = (node) => {
      const parent = node.parent;
      if (!parent) return false;
      if (
        (parent.type === "ImportDeclaration" ||
          parent.type === "ExportNamedDeclaration" ||
          parent.type === "ExportAllDeclaration" ||
          parent.type === "ImportExpression") &&
        parent.source === node
      )
        return true;
      return (
        parent.type === "CallExpression" &&
        parent.callee.type === "Identifier" &&
        parent.callee.name === "require" &&
        parent.arguments[0] === node
      );
    };

    /**
     * Every string in the file: the key's names, and (outside packages/db) a
     * path that reaches the internals or the forge helper, wherever it is
     * written (a variable later handed to import() or require()).
     */
    function checkString(node) {
      const text = stringOf(node);
      if (text === null) return;
      if (keyVariables && KEY_NAMES.has(text))
        report(node, "keyVariable", text);
      if (isSource(node)) return;
      const t = normal(text);
      // packages/db names its own files freely (its ESLint config does).
      if (forge && !inDb && (FORGE.test(t) || FORGE_PACKAGE.test(t)))
        report(node, "forge", text);
      if (internals && reachesInternals(text, filename))
        report(node, "internals", text);
    }

    const isCryptoImport = (node) =>
      node?.type === "ImportExpression" && CRYPTO.has(nameOf(node.source));
    /** require("crypto"), import("crypto"), await import("crypto"). */
    const isCryptoModule = (node) =>
      isCryptoRequire(node) ||
      isCryptoImport(node) ||
      (node?.type === "AwaitExpression" && isCryptoImport(node.argument));
    /** The global Web Crypto object: crypto, globalThis.crypto, globalThis["crypto"]. */
    const isCryptoGlobal = (node) =>
      (node?.type === "Identifier" &&
        node.name === "crypto" &&
        !modules.has("crypto")) ||
      (node?.type === "MemberExpression" &&
        (node.computed
          ? node.property.type === "Literal" && node.property.value === "crypto"
          : node.property.name === "crypto"));
    const reportPattern = (pattern, names) => {
      for (const p of pattern.properties) {
        // { createSign }, { createSign: s }, { ["createSign"]: s }.
        const name =
          p.type === "Property" && (!p.computed || p.key.type === "Literal")
            ? nameOf(p.key)
            : null;
        if (names.has(name)) report(p, "signing", name);
      }
    };

    const isCryptoRequire = (node) =>
      node?.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "require" &&
      CRYPTO.has(nameOf(node.arguments[0]));

    return {
      Identifier(node) {
        if (keyVariables && KEY_NAMES.has(node.name))
          report(node, "keyVariable", node.name);
      },
      Literal: checkString,
      TemplateLiteral: checkString,
      ImportDeclaration(node) {
        const source = node.source.value;
        checkSource(node, source);
        if (!signing || !CRYPTO.has(source)) return;
        for (const s of node.specifiers) {
          if (s.type === "ImportSpecifier") {
            const name = nameOf(s.imported);
            if (SIGNING.has(name)) report(s, "signing", name);
          } else modules.add(s.local.name);
        }
      },
      ImportExpression(node) {
        checkSource(node, nameOf(node.source));
      },
      ExportNamedDeclaration(node) {
        if (node.source) checkSource(node, node.source.value);
      },
      ExportAllDeclaration(node) {
        checkSource(node, node.source.value);
      },
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require")
          checkSource(node, nameOf(node.arguments[0]));
      },
      VariableDeclarator(node) {
        if (!signing || !node.init) return;
        const init = node.init;
        if (isCryptoModule(init)) {
          if (node.id.type === "Identifier") modules.add(node.id.name);
          else if (node.id.type === "ObjectPattern")
            reportPattern(node.id, SIGNING);
          return;
        }
        if (node.id.type !== "ObjectPattern") return;
        // const { createSign } = c, where c is the module.
        if (init.type === "Identifier" && modules.has(init.name))
          return reportPattern(node.id, SIGNING);
        // const { subtle } = crypto / globalThis.crypto.
        if (isCryptoGlobal(init)) reportPattern(node.id, WEB_SIGNING);
      },
      MemberExpression(node) {
        if (!signing) return;
        const name = node.computed ? nameOf(node.property) : node.property.name;
        if (!SIGNING.has(name)) return;
        const obj = node.object;
        if (obj.type === "Identifier" && modules.has(obj.name))
          return report(node, "signing", name);
        if (isCryptoModule(obj)) return report(node, "signing", name);
        // Web Crypto: crypto.subtle, globalThis.crypto.subtle,
        // globalThis["crypto"].subtle, window.crypto.subtle.
        if (isCryptoGlobal(obj) && WEB_SIGNING.has(name))
          report(node, "signing", name);
      },
    };
  },
};

/**
 * `mango/data-api-url-only` (neon-move-plan.md, stage 5 build outline, row
 * 5.1): the Neon Data API's address, MW_DATA_API_URL, is server-only and is
 * read in one file, packages/db/src/env.ts (dataApiUrl()). Any identifier,
 * property, destructured name or string with the name is refused
 * elsewhere, however it is read. packages/db's config turns it off for
 * src/env.ts and for its own tests and test harness.
 */
const DATA_API_URL = "MW_DATA_API_URL";

const dataApiUrlOnly = {
  meta: {
    type: "problem",
    docs: {
      description: "Read MW_DATA_API_URL only in packages/db/src/env.ts",
    },
    messages: {
      dataApiUrl:
        "MW_DATA_API_URL is read only in packages/db/src/env.ts (dataApiUrl()): the Data API's address is server-only and read in one place (neon-move-plan.md, row 5.1).",
    },
    schema: [],
  },
  create(context) {
    const check = (node, name) => {
      if (name === DATA_API_URL)
        context.report({ node, messageId: "dataApiUrl" });
    };
    return {
      Identifier: (node) => check(node, node.name),
      Literal: (node) => check(node, stringOf(node)),
      TemplateLiteral: (node) => check(node, stringOf(node)),
    };
  },
};

export const signerPlugin = {
  meta: { name: "mango" },
  rules: {
    "signer-only": signerOnly,
    "data-api-url-only": dataApiUrlOnly,
    // service-key.mjs (issue #277): one plugin may be named `mango`.
    "service-role-key-only": serviceRoleKeyOnly,
  },
};

/**
 * The flat-config block every workspace gets: `mango/signer-only` on, all
 * its parts, `mango/data-api-url-only` on, and `mango/service-role-key-only`
 * on, both its parts (service-key.mjs).
 */
export const signerRuleBlock = {
  plugins: { mango: signerPlugin },
  rules: {
    "mango/signer-only": "error",
    "mango/data-api-url-only": "error",
    "mango/service-role-key-only": "error",
  },
};
