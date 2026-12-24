/**
 * ESLint keeps a payment provider's code in this package
 * (`mango-entries/payment-provider-only`, @mango/config/eslint/entries.mjs):
 * no other file of any app or package imports a provider's own library or
 * reaches into this package's folders, tests included. The pretend provider
 * (`@mango/payments/pretend`) may be imported by tests, never by runtime code
 * or a script.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RULE = "mango-entries/payment-provider-only";
const linter = (dir: string) =>
  new ESLint({ cwd: fileURLToPath(new URL(dir, import.meta.url)) });

const outside = {
  platform: linter("../../../apps/platform"),
  marketplace: linter("../../../apps/marketplace"),
  booking: linter("../../booking"),
  core: linter("../../core"),
  db: linter("../../db"),
};
const here = linter("../");

async function hits(eslint: ESLint, code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.messages.filter((m) => m.fatal)).toEqual([]);
  return result.messages.filter((m) => m.ruleId === RULE).length;
}

const spellings = (entry: string) => ({
  import: `import { x } from "${entry}";\nexport const y = x;\n`,
  type: `import type { X } from "${entry}";\nexport type Y = X;\n`,
  exportFrom: `export { x } from "${entry}";\n`,
  exportAll: `export * from "${entry}";\n`,
  dynamic: `export const y = () => import("${entry}");\n`,
  require: `export const y = require("${entry}");\n`,
  importType: `export type C = import("${entry}").X;\n`,
  importEquals: `import p = require("${entry}");\nexport const y = p;\n`,
});

const providers = [
  "stripe",
  "stripe/lib/stripe",
  "@stripe/stripe-js",
  "omise",
  "../../payments/src/pretend",
  "../../../packages/payments/src/client",
  "../../payments/tests/provider-suite",
  "@mango/payments/src/provider",
];
const runtime = ["lib/x.ts", "scripts/x.mts", "next.config.ts"];
const tests = ["lib/x.test.ts", "tests/db/x.test.ts", "e2e/x.ts"];

describe.each(Object.entries(outside))("%s", (_, eslint) => {
  it("a provider's code: refused in every file, tests too", async () => {
    for (const entry of providers)
      for (const file of [...runtime, ...tests])
        expect(
          await hits(eslint, spellings(entry).import, file),
          `${entry} in ${file}`,
        ).toBe(1);
  }, 60_000);

  it("the pretend provider: refused but in tests", async () => {
    const code = spellings("@mango/payments/pretend").import;
    for (const file of runtime) expect(await hits(eslint, code, file)).toBe(1);
    for (const file of tests) expect(await hits(eslint, code, file)).toBe(0);
  }, 60_000);

  it("the package's own door, and names that only look alike: fine", async () => {
    for (const entry of [
      "@mango/payments",
      "@mango/payments/types",
      "stripes",
      "./stripe",
      "../lib/payments/src",
    ])
      expect(
        await hits(eslint, spellings(entry).import, "lib/x.ts"),
        entry,
      ).toBe(0);
  }, 60_000);
});

it.each(Object.entries(spellings("stripe")))(
  "every spelling counts: %s",
  async (_, code) => {
    expect(await hits(outside.platform, code, "lib/x.ts")).toBe(1);
  },
  60_000,
);

it("this package may", async () => {
  for (const entry of ["stripe", "./pretend"])
    expect(await hits(here, spellings(entry).import, "src/x.ts")).toBe(0);
}, 60_000);
