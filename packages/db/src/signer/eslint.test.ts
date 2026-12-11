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
