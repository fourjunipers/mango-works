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
const core = linter("../../core");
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
  // TypeScript's own two (the Opus review of 755e395): a type through
  // import(), and import = require().
  importType: `export type C = import("${entry}").X;\n`,
  importEquals: `// eslint-disable-next-line @typescript-eslint/no-require-imports\nimport sb = require("${entry}");\nexport const y = sb;\n`,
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

  // Fable's note on PR 187 (entries.mjs:128): the rule covered app/, lib/
  // and components/ only. It now covers every file that is not a script,
  // a test, an e2e helper or a config file, in the apps and the packages.
  it.each(Object.entries(spellings("@mango/db/direct")))(
    "%s: refused in the rest of the apps' runtime code and in packages/booking and packages/core",
    async (_, text) => {
      for (const [eslint, file] of [
        [platform, "proxy.ts"],
        [platform, "instrumentation.ts"],
        [platform, "i18n/request.ts"],
        [platform, "netlify/functions/x.mts"],
        [marketplace, "proxy.ts"],
        [marketplace, "instrumentation.ts"],
        [marketplace, "netlify/functions/x.mts"],
        [booking, "src/x.ts"],
        [core, "src/x.ts"],
      ] as const)
        expect(
          (await hits(eslint, RULE, text, file)).length,
          file,
        ).toBeGreaterThan(0);
    },
    60_000,
  );

  it("a relative path into packages/db/src/direct or src/script is refused too", async () => {
    for (const source of [
      "../../packages/db/src/direct/index.ts",
      "../../../packages/db/src/script.ts",
      "../../db/src/direct",
    ]) {
      const text = `import { x } from "${source}";\nexport const y = x;\n`;
      expect((await hits(platform, RULE, text, "lib/x.ts")).length, source).toBeGreaterThan(0);
      expect((await hits(booking, RULE, text, "src/x.ts")).length, source).toBeGreaterThan(0);
    }
  }, 60_000);

  it("allowed in the apps' scripts and tests, and in packages/db", async () => {
    const text = spellings("@mango/db/direct").import;
    expect(await hits(platform, RULE, text, "scripts/x.mts")).toEqual([]);
    expect(await hits(platform, RULE, text, "tests/db/x.test.ts")).toEqual([]);
    expect(await hits(platform, RULE, text, "tests/new-stack/seed.mts")).toEqual([]);
    expect(await hits(booking, RULE, text, "src/x.test.ts")).toEqual([]);
    expect(await hits(db, RULE, text, "users/x.mts")).toEqual([]);
  }, 60_000);
});

/**
 * `mango-entries/testing-only`: packages/db's test harness
 * (`@mango/db/testing` and every subpath: clients, sql-caller,
 * sign-in-users, built-app, stack-db, signer-imports) is for tests, e2e
 * helpers and test configs only, never an app's or a package's runtime code
 * (step 5.5).
 */
describe("mango-entries/testing-only", () => {
  const RULE = "mango-entries/testing-only";
  const entries = [
    "@mango/db/testing",
    "@mango/db/testing/clients",
    "@mango/db/testing/sql-caller",
    "@mango/db/testing/sign-in-users",
    "@mango/db/testing/built-app",
    "@mango/db/testing/stack-db",
    "@mango/db/testing/signer-imports",
  ];

  for (const entry of entries)
    it.each(Object.entries(spellings(entry)))(
      `${entry}, %s: refused in runtime code`,
      async (_, text) => {
        for (const [eslint, file] of [
          [platform, "app/x/page.tsx"],
          [platform, "lib/x.ts"],
          [platform, "components/x.tsx"],
          [platform, "proxy.ts"],
          [platform, "instrumentation.ts"],
          [platform, "i18n/request.ts"],
          [platform, "netlify/functions/x.mts"],
          [platform, "scripts/x.mts"],
          [marketplace, "app/x/route.ts"],
          [marketplace, "lib/x.ts"],
          [marketplace, "proxy.ts"],
          [booking, "src/x.ts"],
          [core, "src/x.ts"],
        ] as const)
          expect(
            (await hits(eslint, RULE, text, file)).length,
            `${entry} in ${file}`,
          ).toBeGreaterThan(0);
      },
      60_000,
    );

  it("a relative path into packages/db/testing is refused too", async () => {
    for (const source of [
      "../../packages/db/testing/stack.mts",
      "../../../packages/db/testing/clients.mts",
      "../../db/testing/sql-caller.mts",
    ]) {
      const text = `import { x } from "${source}";\nexport const y = x;\n`;
      expect((await hits(platform, RULE, text, "lib/x.ts")).length, source).toBeGreaterThan(0);
      expect((await hits(booking, RULE, text, "src/x.ts")).length, source).toBeGreaterThan(0);
    }
  }, 60_000);

  it("allowed in tests, e2e helpers, test configs, and in packages/db", async () => {
    const text = spellings("@mango/db/testing/clients").import;
    for (const [eslint, file] of [
      [platform, "tests/db/helpers.ts"],
      [platform, "tests/new-stack/seed.mts"],
      [platform, "e2e/shop-settings.ts"],
      [platform, "e2e-built/steps.ts"],
      [platform, "vitest.db.config.mts"],
      [platform, "playwright.config.ts"],
      [platform, "lib/x.test.ts"],
      [marketplace, "tests/db/helpers.ts"],
      [booking, "src/x.test.ts"],
      [db, "src/x.test.ts"],
      [db, "testing/x.mts"],
    ] as const)
      expect(await hits(eslint, RULE, text, file), file).toEqual([]);
  }, 60_000);
});

/**
 * The configs that may import the test and script entries are the test
 * runners' own (vitest*.config.*, playwright*.config.*), never a build
 * config such as next.config.ts (coordinator's read of PR 190, fault 2).
 */
describe("build configs are runtime code to the entry rules", () => {
  const cases = [
    ["mango-entries/testing-only", "@mango/db/testing/clients"],
    ["mango-entries/testing-only", "@mango/db/testing"],
    ["mango-entries/scripts-only", "@mango/db/direct"],
    ["mango-entries/scripts-only", "@mango/db/script"],
  ] as const;

  it.each(cases)("%s: %s is refused in next.config.ts in each app", async (rule, entry) => {
    for (const [eslint, name] of [
      [platform, "platform"],
      [marketplace, "marketplace"],
    ] as const)
      for (const text of [spellings(entry).import, spellings(entry).dynamic])
        expect(
          (await hits(eslint, rule, text, "next.config.ts")).length,
          `${name}: ${text}`,
        ).toBeGreaterThan(0);
  }, 60_000);

  it("other non-test configs are refused too", async () => {
    const text = spellings("@mango/db/testing/clients").import;
    for (const file of ["postcss.config.mjs", "tailwind.config.ts", "eslint.config.mjs"])
      expect(
        (await hits(platform, "mango-entries/testing-only", text, file)).length,
        file,
      ).toBeGreaterThan(0);
  }, 60_000);

  it("the test runners' configs may still import the testing entries", async () => {
    const text = spellings("@mango/db/testing").import;
    for (const [eslint, file] of [
      [platform, "vitest.config.mts"],
      [platform, "vitest.db.config.mts"],
      [platform, "playwright.config.ts"],
      [platform, "playwright.built.config.ts"],
      [marketplace, "vitest.db.config.mts"],
      [marketplace, "playwright.config.ts"],
      [booking, "vitest.config.mts"],
    ] as const) {
      expect(await hits(eslint, "mango-entries/testing-only", text, file), file).toEqual([]);
      expect(await hits(eslint, "mango-entries/scripts-only", spellings("@mango/db/script").import, file), file).toEqual([]);
    }
  }, 60_000);
});

/**
 * `mango-entries/supabase-only-in-db`: no file outside packages/db imports
 * @supabase/* (root CLAUDE.md, the Neon rules; neon-move-plan.md row 5.5).
 * Tests, scripts and e2e helpers too: they make their clients through
 * @mango/db (testing/clients, script). Every spelling counts.
 */
describe("mango-entries/supabase-only-in-db", () => {
  const RULE = "mango-entries/supabase-only-in-db";

  for (const entry of ["@supabase/supabase-js", "@supabase/ssr", "@supabase/postgrest-js"])
    it.each(Object.entries(spellings(entry)))(
      `${entry}, %s: refused in both apps, packages/booking and packages/core`,
      async (_, text) => {
        for (const [eslint, file] of [
          [platform, "lib/x.ts"],
          [platform, "app/x/page.tsx"],
          [platform, "tests/db/helpers.ts"],
          [platform, "e2e/shop-settings.ts"],
          [platform, "scripts/create-line-provider.mjs"],
          [platform, "scripts/x.mts"],
          [marketplace, "lib/admin-queue.ts"],
          [marketplace, "lib/stations/merge.ts"],
          [marketplace, "tests/db/helpers.ts"],
          [marketplace, "scripts/create-line-provider.mjs"],
          [booking, "src/x.ts"],
          [booking, "src/x.test.ts"],
          [core, "src/x.ts"],
        ] as const)
          expect(
            (await hits(eslint, RULE, text, file)).length,
            `${entry} in ${file}`,
          ).toBeGreaterThan(0);
      },
      60_000,
    );

  it("allowed in packages/db", async () => {
    const text = spellings("@supabase/supabase-js").type;
    for (const file of ["src/x.ts", "testing/clients.mts", "scripts/line-provider/run.mts"])
      expect(await hits(db, RULE, text, file), file).toEqual([]);
  }, 60_000);

  it("@mango/db's own entries are not caught by it", async () => {
    const text = `import type { Db } from "@mango/db/types";\nexport type Y = Db;\n`;
    expect(await hits(platform, RULE, text, "lib/x.ts")).toEqual([]);
  }, 60_000);
});
