/**
 * ESLint keeps the key in one place (§8b.7, §8b.9 row 4.1):
 *
 * - MW_JWT_PRIVATE_KEY and MW_JWKS are read only in the signer
 *   (packages/db/src/signer), in every workspace;
 * - node:crypto's signing (createSign, sign, createPrivateKey, the key-pair
 *   makers, Web Crypto's subtle) is used only in the signer, and in the
 *   any-claims test helper (packages/db/testing/forge.mts), which signs with
 *   keys of its own and may not read the key's variable;
 * - no app or other package can import that helper.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RULE = "mango/signer-only";

function linter(dir: string) {
  return new ESLint({ cwd: fileURLToPath(new URL(dir, import.meta.url)) });
}

const db = linter("../..");
const booking = linter("../../../booking");
const platform = linter("../../../../apps/platform");
const marketplace = linter("../../../../apps/marketplace");

async function hits(eslint: ESLint, code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  const fatal = result.messages.filter((m) => m.fatal);
  expect(fatal).toEqual([]);
  return result.messages.filter((m) => m.ruleId === RULE);
}

const READS = {
  member: "export const k = process.env.MW_JWT_PRIVATE_KEY;\n",
  computed: 'export const k = process.env["MW_JWT_PRIVATE_KEY"];\n',
  destructured:
    "const { MW_JWT_PRIVATE_KEY } = process.env;\nexport const k = MW_JWT_PRIVATE_KEY;\n",
  jwks: "export const k = process.env.MW_JWKS;\n",
  jwksComputed:
    "const name = 'MW_JWKS';\nexport const k = process.env[name];\n",
};

const SIGNING = {
  createSign:
    'import { createSign } from "node:crypto";\nexport const s = createSign;\n',
  sign: 'import { sign } from "crypto";\nexport const s = sign;\n',
  createPrivateKey:
    'import { createPrivateKey } from "node:crypto";\nexport const s = createPrivateKey;\n',
  generateKeyPairSync:
    'import { generateKeyPairSync } from "node:crypto";\nexport const s = generateKeyPairSync;\n',
  namespace:
    'import * as c from "node:crypto";\nexport const s = c.createSign;\n',
  defaultImport: 'import c from "node:crypto";\nexport const s = c.sign;\n',
  require:
    'const c = require("node:crypto");\nexport const s = c.createSign;\n',
  subtle: "export const s = crypto.subtle;\n",
  webcrypto:
    'import { webcrypto } from "node:crypto";\nexport const s = webcrypto;\n',
  // Fable's review of 1fd73b1, point 2: three shapes the rule missed.
  defaultDestructured:
    'import c from "node:crypto";\nconst { createSign } = c;\nexport const s = createSign;\n',
  namespaceDestructured:
    'import * as c from "node:crypto";\nconst { sign } = c;\nexport const s = sign;\n',
  dynamicImportDestructured:
    'const { createSign } = await import("node:crypto");\nexport const s = createSign;\n',
  dynamicImportBound:
    'const c = await import("node:crypto");\nexport const s = c.createPrivateKey;\n',
  dynamicImportMember:
    'export const s = (await import("node:crypto")).generateKeyPairSync;\n',
  globalComputed: 'export const s = globalThis["crypto"].subtle;\n',
  subtleDestructured: "const { subtle } = crypto;\nexport const s = subtle;\n",
  globalSubtleDestructured:
    "const { subtle } = globalThis.crypto;\nexport const s = subtle;\n",
};

describe("the key's variables are read only in the signer", () => {
  it.each(Object.entries(READS))(
    "%s: allowed in packages/db/src/signer",
    async (_, code) => {
      expect(await hits(db, code, "src/signer/index.ts")).toEqual([]);
      expect(await hits(db, code, "src/signer/keys.ts")).toEqual([]);
    },
    60_000,
  );

  it.each(Object.entries(READS))(
    "%s: refused everywhere else",
    async (_, code) => {
      expect((await hits(db, code, "src/admin.ts")).length).toBeGreaterThan(0);
      expect(
        (await hits(db, code, "src/auth/server.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(db, code, "testing/stack.mts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(db, code, "testing/forge.mts")).length,
      ).toBeGreaterThan(0);
      expect((await hits(db, code, "jwks/write.mts")).length).toBeGreaterThan(
        0,
      );
      expect(
        (await hits(booking, code, "src/probe.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(platform, code, "lib/probe.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(platform, code, "scripts/seed.mts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(marketplace, code, "lib/probe.ts")).length,
      ).toBeGreaterThan(0);
    },
    120_000,
  );
});

describe("node:crypto's signing is used only in the signer and the test helper", () => {
  it.each(Object.entries(SIGNING))(
    "%s: allowed in the signer and testing/forge.mts",
    async (_, code) => {
      expect(await hits(db, code, "src/signer/core.ts")).toEqual([]);
      expect(await hits(db, code, "testing/forge.mts")).toEqual([]);
    },
    60_000,
  );

  it.each(Object.entries(SIGNING))(
    "%s: refused everywhere else",
    async (_, code) => {
      expect((await hits(db, code, "src/admin.ts")).length).toBeGreaterThan(0);
      expect(
        (await hits(db, code, "testing/stack.mts")).length,
      ).toBeGreaterThan(0);
      expect((await hits(db, code, "jwks/write.mts")).length).toBeGreaterThan(
        0,
      );
      expect(
        (await hits(booking, code, "src/probe.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(platform, code, "lib/probe.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(marketplace, code, "app/api/probe/route.ts")).length,
      ).toBeGreaterThan(0);
    },
    120_000,
  );

  it("leaves the rest of node:crypto alone (randomUUID, createHash, timingSafeEqual)", async () => {
    const code =
      'import { randomUUID, createHash, timingSafeEqual, createHmac } from "node:crypto";\nexport const a = [randomUUID, createHash, timingSafeEqual, createHmac];\n';
    expect(await hits(platform, code, "lib/probe.ts")).toEqual([]);
    expect(await hits(db, code, "src/admin.ts")).toEqual([]);
  }, 60_000);

  it("leaves the same members alone when destructured or reached another way", async () => {
    for (const code of [
      'import c from "node:crypto";\nconst { randomUUID, createHash } = c;\nexport const a = [randomUUID, createHash];\n',
      'const { randomUUID } = await import("node:crypto");\nexport const a = randomUUID;\n',
      "const { randomUUID, getRandomValues } = crypto;\nexport const a = [randomUUID, getRandomValues];\n",
      'export const a = globalThis["crypto"].randomUUID;\n',
    ]) {
      expect(await hits(platform, code, "lib/probe.ts")).toEqual([]);
    }
  }, 60_000);
});

describe("no app or other package can import the any-claims helper", () => {
  const imports = [
    'import { forgeToken } from "@mango/db/testing/forge";\nexport const f = forgeToken;\n',
    'import { forgeToken } from "../../packages/db/testing/forge.mts";\nexport const f = forgeToken;\n',
    'export const f = import("@mango/db/testing/forge.mts");\n',
  ];

  it.each(imports)(
    "refused in the apps and in booking: %s",
    async (code) => {
      expect(
        (await hits(platform, code, "tests/probe.test.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(platform, code, "lib/probe.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(marketplace, code, "tests/probe.test.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(booking, code, "src/probe.ts")).length,
      ).toBeGreaterThan(0);
    },
    120_000,
  );

  it("refused in packages/db outside its tests and testing/ (the signer, the factories)", async () => {
    const code =
      'import { forgeToken } from "../../testing/forge.mts";\nexport const f = forgeToken;\n';
    expect(
      (await hits(db, code, "src/signer/index.ts")).length,
    ).toBeGreaterThan(0);
    expect((await hits(db, code, "src/admin.ts")).length).toBeGreaterThan(0);
  }, 60_000);

  it("allowed for packages/db's own stack tests", async () => {
    const code =
      'import { forgeToken } from "../testing/forge.mts";\nexport const f = forgeToken;\n';
    expect(await hits(db, code, "stack/forgeries.stack.test.mts")).toEqual([]);
  }, 60_000);
});

// Fable's review of 1fd73b1, point 1: the signer's core, the key parser and
// the checked-session mark are packages/db's own. Outside packages/db no
// import reaches them, however the path is spelled; nor any @mango/db/src/
// deep path (the package's exports are the only way in).
describe("no app or other package imports the signer's internals", () => {
  const FABLE = {
    core: 'import { createSigner } from "../../../packages/db/src/signer/core";\nexport const f = createSigner;\n',
    checked:
      'import { checkedSession } from "../../../packages/db/src/auth/checked";\nexport const f = checkedSession;\n',
    keys: 'import { parsePrivateKey } from "../../../packages/db/src/signer/keys";\nexport const f = parsePrivateKey;\n',
  };

  it.each(Object.entries(FABLE))(
    "Fable's case, %s: refused in apps/platform/lib/x.ts",
    async (_, code) => {
      expect((await hits(platform, code, "lib/x.ts")).length).toBeGreaterThan(
        0,
      );
    },
    60_000,
  );

  const SPELLINGS: [string, string, string][] = [
    // [linter, file, source]
    ["platform", "lib/x.ts", "../../../packages/db/src/signer/core.ts"],
    ["platform", "lib/x.ts", "../../../packages/db/src/auth/checked.js"],
    ["platform", "lib/deep/x.ts", "../../../../packages/db/src/signer/keys"],
    ["platform", "lib/x.ts", "../../../packages/db/src/signer/../signer/core"],
    ["platform", "lib/x.ts", "../../../packages\\db\\src\\signer\\core"],
    ["platform", "lib/x.ts", "../../../node_modules/@mango/db/src/signer/core"],
    ["platform", "tests/x.test.ts", "../../../packages/db/src/auth/checked"],
    ["marketplace", "lib/x.ts", "../../../packages/db/src/signer/keys.ts"],
    ["booking", "src/x.ts", "../../db/src/signer/core"],
    ["booking", "src/x.ts", "../../db/src/auth/checked.ts"],
    ["platform", "lib/x.ts", "@mango/db/src/signer/core"],
    ["platform", "lib/x.ts", "@mango/db/src/auth/server"],
    ["marketplace", "lib/x.ts", "@mango/db/src/rows"],
  ];
  const LINTERS: Record<string, ESLint> = { platform, marketplace, booking };
  const forms = (source: string) => [
    `import { x } from ${JSON.stringify(source)};\nexport const f = x;\n`,
    `export { x } from ${JSON.stringify(source)};\n`,
    `export * from ${JSON.stringify(source)};\n`,
    `export const f = import(${JSON.stringify(source)});\n`,
    `export const f = require(${JSON.stringify(source)});\n`,
  ];

  it.each(SPELLINGS)(
    "%s %s: %s refused as import, export-from, dynamic import and require",
    async (which, file, source) => {
      for (const code of forms(source))
        expect(
          (await hits(LINTERS[which], code, file)).length,
          code,
        ).toBeGreaterThan(0);
    },
    120_000,
  );

  it("leaves the package's exports and other packages alone", async () => {
    for (const code of [
      'import { getSessionUser } from "@mango/db/auth/server";\nexport const f = getSessionUser;\n',
      'import { userToken } from "@mango/db/signer";\nexport const f = userToken;\n',
      'import { exactlyOne } from "@mango/db/rows";\nexport const f = exactlyOne;\n',
      'import { x } from "../../../packages/core/src/money";\nexport const f = x;\n',
      'import { x } from "./signer/core";\nexport const f = x;\n',
    ])
      expect(await hits(platform, code, "lib/x.ts")).toEqual([]);
  }, 60_000);

  it("allowed inside packages/db (the signer, the sign-in helper, testing/, the tests)", async () => {
    const cases: [string, string][] = [
      [
        "src/signer/index.ts",
        'import { createSigner } from "./core";\nexport const f = createSigner;\n',
      ],
      [
        "src/auth/server.ts",
        'import { checkedSession } from "./checked";\nexport const f = checkedSession;\n',
      ],
      [
        "testing/stack.mts",
        'import { createSigner } from "../src/signer/core.ts";\nexport const f = createSigner;\n',
      ],
      [
        "jwks/write.mts",
        'import { readKeySet } from "../src/signer/keys.ts";\nexport const f = readKeySet;\n',
      ],
      [
        "src/signer/signer.test.ts",
        'import { checkedSession } from "../auth/checked";\nexport const f = checkedSession;\n',
      ],
    ];
    for (const [file, code] of cases)
      expect(await hits(db, code, file)).toEqual([]);
  }, 60_000);
});

// Fable's re-check of b7009d0: a backtick specifier with no ${} is a string
// like any other, and a path string that reaches the internals or the forge
// helper is refused wherever it appears outside packages/db, as the key's
// names are.
describe("backtick specifiers, and path strings anywhere in the file", () => {
  const BACKTICKS: [string, string][] = [
    [
      "internals: dynamic import of core",
      "export const f = await import(`../../../packages/db/src/signer/core`);\n",
    ],
    [
      "internals: require of core",
      "export const f = require(`../../../packages/db/src/signer/core`);\n",
    ],
    [
      "internals: require of checked",
      "export const f = require(`../../../packages/db/src/auth/checked`);\n",
    ],
    [
      "internals: dynamic import of checked",
      "export const f = await import(`../../../packages/db/src/auth/checked`);\n",
    ],
    [
      "signing: await import of node:crypto",
      "const { createSign } = await import(`node:crypto`);\nexport const f = createSign;\n",
    ],
    [
      "signing: require of node:crypto",
      "const { createSign } = require(`node:crypto`);\nexport const f = createSign;\n",
    ],
    [
      "forge: dynamic import",
      "export const f = import(`../../packages/db/testing/forge.mts`);\n",
    ],
    [
      "forge: require",
      "export const f = require(`../../packages/db/testing/forge.mts`);\n",
    ],
  ];

  it.each(BACKTICKS)(
    "%s with backticks: refused in apps/platform/lib/x.ts",
    async (_, code) => {
      expect((await hits(platform, code, "lib/x.ts")).length).toBeGreaterThan(
        0,
      );
    },
    60_000,
  );

  const STRINGS: [string, string][] = [
    [
      "core, quoted",
      'const p = "../../../packages/db/src/signer/core";\nexport const f = await import(p);\n',
    ],
    [
      "core, backticks",
      "const p = `../../../packages/db/src/signer/core`;\nexport const f = await import(p);\n",
    ],
    [
      "checked, quoted, passed to require",
      'const p = "../../../packages/db/src/auth/checked.ts";\nexport const f = require(p);\n',
    ],
    [
      "keys, by an @mango/db/src deep path",
      'const p = "@mango/db/src/signer/keys";\nexport const f = await import(p);\n',
    ],
    [
      "the forge helper",
      'const p = "../../packages/db/testing/forge.mts";\nexport const f = await import(p);\n',
    ],
  ];

  it.each(STRINGS)(
    "a path string to %s, held in a variable: refused",
    async (_, code) => {
      expect((await hits(platform, code, "lib/x.ts")).length).toBeGreaterThan(
        0,
      );
      expect(
        (await hits(marketplace, code, "lib/x.ts")).length,
      ).toBeGreaterThan(0);
    },
    60_000,
  );

  it("an ordinary string mentioning signer or core is left alone", async () => {
    for (const code of [
      'export const a = "signer";\n',
      'export const a = "core";\n',
      "export const a = `the signer's core keeps the key`;\n",
      'export const a = "src/signer/core is packages/db\'s own";\n',
      'export const a = "../core/money";\n',
      'export const a = "@mango/db/signer";\n',
    ])
      expect(await hits(platform, code, "lib/x.ts")).toEqual([]);
  }, 60_000);

  it("path strings are allowed inside packages/db", async () => {
    const code =
      'const p = "../src/signer/core.ts";\nexport const f = await import(p);\n';
    expect(await hits(db, code, "testing/stack.mts")).toEqual([]);
  }, 60_000);
});
