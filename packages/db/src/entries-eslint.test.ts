/**
 * ESLint keeps two of packages/db's entries where they belong
 * (neon-move-plan.md, stage 5 build outline, rows 5.3 and 5.4):
 *
 * - `mango-entries/price-writer-only`: `@mango/db/price-writer` (the 14
 *   price-writing functions as `platform_server`) is imported by two files
 *   only, the platform's lib/staff-booking.ts and lib/order-calls.ts.
 * - `mango-entries/scripts-only`: `@mango/db/direct` (the scripts' direct
 *   connection as `service_role`) and `@mango/db/script` (the scripts'
 *   Supabase client with the service-role key) are refused in both apps'
 *   app/, lib/ and components/.
 *
 * A static import, a type import, an export-from, a dynamic import and a
 * require each count.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function linter(dir: string) {
  return new ESLint({ cwd: fileURLToPath(new URL(dir, import.meta.url)) });
}

const db = linter("../");
const booking = linter("../../booking");
const platform = linter("../../../apps/platform");
const marketplace = linter("../../../apps/marketplace");

async function hits(
  eslint: ESLint,
  rule: string,
  code: string,
  filePath: string,
) {
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.messages.filter((m) => m.fatal)).toEqual([]);
  return result.messages.filter((m) => m.ruleId === rule);
}

const spellings = (entry: string) => ({
  import: `import { x } from "${entry}";\nexport const y = x;\n`,
  type: `import type { X } from "${entry}";\nexport type Y = X;\n`,
  exportFrom: `export { x } from "${entry}";\n`,
  exportAll: `export * from "${entry}";\n`,
  dynamic: `export const y = () => import("${entry}");\n`,
  require: `// eslint-disable-next-line @typescript-eslint/no-require-imports\nexport const y = require("${entry}");\n`,
});

describe("mango-entries/price-writer-only", () => {
  const RULE = "mango-entries/price-writer-only";
  const code = spellings("@mango/db/price-writer");

  it.each(Object.entries(code))(
    "%s: allowed in lib/staff-booking.ts and lib/order-calls.ts",
    async (_, text) => {
      expect(await hits(platform, RULE, text, "lib/staff-booking.ts")).toEqual(
        [],
      );
      expect(await hits(platform, RULE, text, "lib/order-calls.ts")).toEqual(
        [],
      );
    },
    60_000,
  );

  it.each(Object.entries(code))(
    "%s: refused anywhere else in either app and in packages/booking",
    async (_, text) => {
      for (const file of [
        "lib/x.ts",
        "lib/order-changes.ts",
        "app/[tenant]/orders/[id]/actions.ts",
        "app/[tenant]/new-order/actions.ts",
        "components/x.tsx",
        "scripts/x.mts",
        "tests/db/x.test.ts",
        "e2e/x.ts",
      ])
        expect(
          (await hits(platform, RULE, text, file)).length,
          file,
        ).toBeGreaterThan(0);
      expect(
        (await hits(marketplace, RULE, text, "lib/x.ts")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(booking, RULE, text, "src/x.ts")).length,
      ).toBeGreaterThan(0);
    },
    60_000,
  );

  it("a file of the same name elsewhere is refused (the path, not the name)", async () => {
    expect(
      (await hits(platform, RULE, code.import, "app/lib/staff-booking.ts"))
        .length,
    ).toBeGreaterThan(0);
    expect(
      (await hits(marketplace, RULE, code.import, "lib/order-calls.ts")).length,
    ).toBeGreaterThan(0);
  }, 60_000);

  it("the list's own entry (@mango/db/price-writers) is free everywhere", async () => {
    const text = `import { PRICE_WRITERS } from "@mango/db/price-writers";\nexport const y = PRICE_WRITERS;\n`;
    expect(await hits(platform, RULE, text, "lib/x.ts")).toEqual([]);
    expect(await hits(platform, RULE, text, "tests/db/x.test.ts")).toEqual([]);
  }, 60_000);
});

describe("mango-entries/scripts-only", () => {
  const RULE = "mango-entries/scripts-only";

  for (const entry of ["@mango/db/direct", "@mango/db/script"])
    it.each(Object.entries(spellings(entry)))(
      `${entry}, %s: refused in both apps' app/, lib/ and components/`,
      async (_, text) => {
        for (const [eslint, file] of [
          [platform, "app/x/page.tsx"],
          [platform, "app/[tenant]/orders/[id]/actions.ts"],
          [platform, "lib/x.ts"],
          [platform, "components/x.tsx"],
          [marketplace, "app/x/route.ts"],
          [marketplace, "lib/x.ts"],
          [marketplace, "components/x.tsx"],
        ] as const)
          expect(
            (await hits(eslint, RULE, text, file)).length,
            file,
          ).toBeGreaterThan(0);
      },
      60_000,
    );

  it("allowed in the apps' scripts and tests, and in packages/db", async () => {
    const text = spellings("@mango/db/direct").import;
    expect(await hits(platform, RULE, text, "scripts/x.mts")).toEqual([]);
    expect(await hits(platform, RULE, text, "tests/db/x.test.ts")).toEqual([]);
    expect(await hits(db, RULE, text, "users/x.mts")).toEqual([]);
  }, 60_000);
});
