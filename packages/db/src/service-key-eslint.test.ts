/**
 * Issue #277: `mango/service-role-key-only` (@mango/config/eslint/service-key.mjs).
 * SUPABASE_SERVICE_ROLE_KEY is named only in packages/db's server-only
 * modules that make a service-role client (src/admin.ts, src/storage.ts),
 * its scripts, its stack and test harness and its tests, and in a short
 * named list of the apps' test helpers, e2e helpers and scripts. Nowhere
 * else: no app runtime file, nothing in packages/booking or packages/core.
 * The storage module's own client, createAdminStorageClient, is named only
 * in src/storage.ts.
 *
 * Every "allowed" case shows the file was linted, with the rule on: the
 * same text also names createAdminStorageClient, which the rule's other
 * part refuses there (in src/storage.ts, where both parts are off, the
 * text names MW_DATA_API_URL, which `mango/data-api-url-only` refuses).
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { nextApp } from "@mango/config/eslint/next";

const RULE = "mango/service-role-key-only";

function linter(dir: string) {
  return new ESLint({ cwd: fileURLToPath(new URL(dir, import.meta.url)) });
}

const db = linter("../");
const booking = linter("../../booking");
const core = linter("../../core");
const platform = linter("../../../apps/platform");
const marketplace = linter("../../../apps/marketplace");

async function lint(eslint: ESLint, code: string, filePath: string) {
  expect(await eslint.isPathIgnored(filePath), `${filePath} is linted`).toBe(
    false,
  );
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.messages.filter((m) => m.fatal)).toEqual([]);
  return result.messages;
}

/** The key part's hits (messageId "serviceKey"). */
async function keyHits(eslint: ESLint, code: string, filePath: string) {
  return (await lint(eslint, code, filePath)).filter(
    (m) => m.ruleId === RULE && m.messageId === "serviceKey",
  );
}

const READS = {
  member: "export const k = process.env.SUPABASE_SERVICE_ROLE_KEY;\n",
  computed: 'export const k = process.env["SUPABASE_SERVICE_ROLE_KEY"];\n',
  destructured:
    "const { SUPABASE_SERVICE_ROLE_KEY } = process.env;\nexport const k = SUPABASE_SERVICE_ROLE_KEY;\n",
  byName:
    "const name = `SUPABASE_SERVICE_ROLE_KEY`;\nexport const k = process.env[name];\n",
};

/** Names the storage client too: the rule's other part still refuses that. */
const withSentinel = (code: string) =>
  `${code}export const c = "createAdminStorageClient";\n`;

async function expectAllowed(eslint: ESLint, code: string, filePath: string) {
  const messages = await lint(eslint, withSentinel(code), filePath);
  const ours = messages.filter((m) => m.ruleId === RULE);
  expect(
    ours.filter((m) => m.messageId === "serviceKey"),
    `${filePath}: the key allowed`,
  ).toEqual([]);
  expect(
    ours.filter((m) => m.messageId === "storageClient").length,
    `${filePath}: linted with the rule on`,
  ).toBeGreaterThan(0);
}

async function expectRefused(eslint: ESLint, code: string, filePath: string) {
  expect(
    (await keyHits(eslint, code, filePath)).length,
    `${filePath}: the key refused`,
  ).toBeGreaterThan(0);
}

const DB_ALLOWED = [
  "src/admin.ts",
  "scripts/photo-orphans/core.mts",
  "scripts/x/run.mts",
  "testing/stack.mts",
  "testing/x.mts",
  "stack/x.stack.test.mts",
  "stack/helpers.mts",
  "src/x.test.ts",
  "jwks/x.test.mts",
];
const DB_REFUSED = [
  "src/server.ts",
  "src/public.ts",
  "src/client.ts",
  "src/env.ts",
  "src/storage-paths.ts",
  "src/storage-list.ts",
  "src/auth/x.ts",
  "jwks/write.mts",
  "migrate/x.mts",
];

const PLATFORM_ALLOWED = [
  "tests/db/helpers.ts",
  "tests/db/booking-rules.test.ts",
  "e2e/shop-settings.ts",
  "scripts/seed.mts",
];
const MARKETPLACE_ALLOWED = [
  "tests/db/helpers.ts",
  "app/admin/photo-delete.test.ts",
  "app/vendor/actions/photo-delete.test.ts",
];
/** Runtime files and unlisted tests, helpers and scripts in each app. */
const APP_REFUSED = [
  "app/x/page.tsx",
  "app/x/actions.ts",
  "app/api/x/route.ts",
  "lib/x.ts",
  "components/x.tsx",
  "netlify/functions/x.mts",
  "proxy.ts",
  "instrumentation.ts",
  "i18n/x.ts",
  "tests/db/x.test.ts",
  "tests/db/global-setup.ts",
  "e2e/x.ts",
  "scripts/x.mts",
  "app/x.test.ts",
  "lib/x.test.ts",
];

describe("SUPABASE_SERVICE_ROLE_KEY is named only in packages/db's service-role modules, scripts and tests, and the apps' named helpers", () => {
  it.each(Object.entries(READS))(
    "%s: allowed in packages/db's src/admin.ts, scripts, stack, testing and tests",
    async (_, code) => {
      for (const file of DB_ALLOWED) await expectAllowed(db, code, file);
    },
    120_000,
  );

  it.each(Object.entries(READS))(
    "%s: allowed in src/storage.ts (which may name its own client too)",
    async (_, code) => {
      const messages = await lint(
        db,
        `${withSentinel(code)}export const u = "MW_DATA_API_URL";\n`,
        "src/storage.ts",
      );
      expect(messages.filter((m) => m.ruleId === RULE)).toEqual([]);
      expect(
        messages.filter((m) => m.ruleId === "mango/data-api-url-only").length,
        "src/storage.ts is linted",
      ).toBeGreaterThan(0);
    },
    60_000,
  );

  it.each(Object.entries(READS))(
    "%s: refused in the rest of packages/db",
    async (_, code) => {
      for (const file of DB_REFUSED) await expectRefused(db, code, file);
    },
    120_000,
  );

  it.each(Object.entries(READS))(
    "%s: allowed in the apps' named files only",
    async (_, code) => {
      for (const file of PLATFORM_ALLOWED)
        await expectAllowed(platform, code, file);
      for (const file of MARKETPLACE_ALLOWED)
        await expectAllowed(marketplace, code, file);
    },
    180_000,
  );

  it.each(Object.entries(READS))(
    "%s: refused in every other app file, runtime or test",
    async (_, code) => {
      for (const file of APP_REFUSED) {
        await expectRefused(platform, code, file);
        await expectRefused(marketplace, code, file);
      }
      // One app's named file is not named in the other.
      await expectRefused(marketplace, code, "e2e/shop-settings.ts");
      await expectRefused(platform, code, "app/admin/photo-delete.test.ts");
    },
    300_000,
  );

  it.each(Object.entries(READS))(
    "%s: refused everywhere in packages/booking and packages/core",
    async (_, code) => {
      for (const file of ["src/x.ts", "src/book-online.ts", "src/x.test.ts"])
        await expectRefused(booking, code, file);
      for (const file of ["src/x.ts", "src/x.test.ts"])
        await expectRefused(core, code, file);
    },
    120_000,
  );
});

describe("createAdminStorageClient is named only in src/storage.ts", () => {
  const imports =
    'import { createAdminStorageClient } from "@mango/db/storage";\nexport const s = createAdminStorageClient;\n';
  const storageClientHits = async (
    eslint: ESLint,
    code: string,
    file: string,
  ) =>
    (await lint(eslint, code, file)).filter(
      (m) => m.ruleId === RULE && m.messageId === "storageClient",
    );

  it("refused in packages/db outside src/storage.ts, its tests included", async () => {
    for (const file of [
      "src/admin.ts",
      "src/server.ts",
      "src/x.test.ts",
      "testing/x.mts",
    ])
      expect(
        (await storageClientHits(db, imports, file)).length,
        file,
      ).toBeGreaterThan(0);
  }, 60_000);

  it("refused in the apps, their named files included", async () => {
    for (const file of [
      "app/admin/actions.ts",
      "tests/db/helpers.ts",
      "app/admin/photo-delete.test.ts",
    ])
      expect(
        (await storageClientHits(marketplace, imports, file)).length,
        file,
      ).toBeGreaterThan(0);
    expect(
      (await storageClientHits(platform, imports, "lib/x.ts")).length,
    ).toBeGreaterThan(0);
  }, 120_000);
});

describe("an app's named list holds files only, and no runtime file", () => {
  it.each([
    ["a runtime file", "lib/x.ts"],
    ["a page", "app/x/page.tsx"],
    ["a component", "components/x.tsx"],
    ["a Netlify function", "netlify/functions/x.mts"],
    ["a root file", "proxy.ts"],
    ["a folder", "tests/db/"],
    ["a glob", "tests/**"],
    ["a glob in a name", "tests/db/*.test.ts"],
    ["a test glob under app/", "app/**/*.test.ts"],
    ["a climb", "tests/../lib/x.ts"],
    ["a folder with no extension", "tests/db"],
    ["an absolute path", "/tests/db/helpers.ts"],
    ["not a string", 42 as unknown as string],
  ])("refuses %s (%s)", (_, entry) => {
    expect(() =>
      nextApp("marketplace", { serviceKeyAllowed: [entry] }),
    ).toThrow(/serviceKeyAllowed/);
  });

  it("accepts the apps' own lists", () => {
    expect(() =>
      nextApp("platform", { serviceKeyAllowed: PLATFORM_ALLOWED }),
    ).not.toThrow();
    expect(() =>
      nextApp("marketplace", { serviceKeyAllowed: MARKETPLACE_ALLOWED }),
    ).not.toThrow();
  });
});
