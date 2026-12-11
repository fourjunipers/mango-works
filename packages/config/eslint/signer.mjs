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
//
// A custom rule, not a no-restricted-imports or no-restricted-syntax entry,
// so it can't be switched off by an app's own block for those rules (flat
// config replaces a rule's options per block; it doesn't merge them).
// packages/db/eslint.config.mjs turns each part off where it belongs.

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
const FORGE = /(^|\/)testing\/forge(\.m?[jt]s)?$/;
const FORGE_PACKAGE = /^@mango\/db\/testing\/forge/;

const messages = {
  keyVariable:
    "{{name}} is read only in the signer (packages/db/src/signer): the key is kept in one place (neon-move-plan.md §8b.7).",
  signing:
    "node:crypto's {{name}} is used only in the signer (packages/db/src/signer) and packages/db/testing/forge.mts: nothing else signs (neon-move-plan.md §8b.9 row 4.1).",
  forge:
    "packages/db/testing/forge.mts signs any claims: only packages/db's own tests may import it (neon-move-plan.md §8b.9 row 4.1).",
};

const nameOf = (node) =>
  node?.type === "Identifier"
    ? node.name
    : node?.type === "Literal" && typeof node.value === "string"
      ? node.value
      : null;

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
    } = context.options[0] ?? {};
    /** Local names bound to the whole crypto module (default, namespace, require). */
    const modules = new Set();

    const report = (node, messageId, name) =>
      context.report({ node, messageId, data: { name } });

    const checkSource = (node, source) => {
      if (
        forge &&
        typeof source === "string" &&
        (FORGE.test(source) || FORGE_PACKAGE.test(source))
      )
        report(node, "forge", source);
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
      Literal(node) {
        if (
          keyVariables &&
          typeof node.value === "string" &&
          KEY_NAMES.has(node.value)
        )
          report(node, "keyVariable", node.value);
      },
      TemplateLiteral(node) {
        if (
          keyVariables &&
          node.expressions.length === 0 &&
          KEY_NAMES.has(node.quasis[0].value.cooked)
        )
          report(node, "keyVariable", node.quasis[0].value.cooked);
      },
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
        if (!signing || !isCryptoRequire(node.init)) return;
        if (node.id.type === "Identifier") modules.add(node.id.name);
        else if (node.id.type === "ObjectPattern")
          for (const p of node.id.properties) {
            const name = p.type === "Property" ? nameOf(p.key) : null;
            if (SIGNING.has(name)) report(p, "signing", name);
          }
      },
      MemberExpression(node) {
        if (!signing) return;
        const name = node.computed ? nameOf(node.property) : node.property.name;
        if (!SIGNING.has(name)) return;
        const obj = node.object;
        if (obj.type === "Identifier" && modules.has(obj.name))
          return report(node, "signing", name);
        if (isCryptoRequire(obj)) return report(node, "signing", name);
        // Web Crypto: crypto.subtle, globalThis.crypto.subtle, window.crypto.subtle.
        const isCryptoGlobal =
          (obj.type === "Identifier" && obj.name === "crypto") ||
          (obj.type === "MemberExpression" &&
            !obj.computed &&
            obj.property.name === "crypto");
        if (isCryptoGlobal && (name === "subtle" || name === "webcrypto"))
          report(node, "signing", name);
      },
    };
  },
};

export const signerPlugin = {
  meta: { name: "mango" },
  rules: { "signer-only": signerOnly },
};

/** The flat-config block every workspace gets: the rule on, all three parts. */
export const signerRuleBlock = {
  plugins: { mango: signerPlugin },
  rules: { "mango/signer-only": "error" },
};
