/**
 * Sign-in goes through one helper (root CLAUDE.md, the Neon rules):
 * `@mango/db/auth/*`. The lint rule refuses any `.auth` reach into a client
 * in this app; the test helpers and the LINE set-up script on the short
 * named list in eslint.config.mjs are the only exceptions.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({
  cwd: fileURLToPath(new URL("../..", import.meta.url)),
});

async function refused(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter(
    (message) =>
      message.ruleId === "no-restricted-properties" &&
      message.message.includes("@mango/db/auth"),
  );
}

const stray = "export const a = async (db: any) => db.auth.getClaims();";

describe("sign-in only through @mango/db/auth", () => {
  it("refuses a stray .auth call across the app", async () => {
    for (const filePath of [
      "app/(customer)/[locale]/login/probe.tsx",
      "app/(customer)/[locale]/account/probe.tsx",
      "app/auth/probe/route.ts",
      "app/admin/probe.tsx",
      "lib/auth/probe.ts",
      "lib/data/probe.ts",
      "proxy.ts",
    ]) {
      expect((await refused(stray, filePath)).length, filePath)
        .toBeGreaterThan(0);
    }
    // Its own limit: the first to run, so it loads ESLint and all its rules.
  }, 120_000);

  it("refuses admin, bracket and destructured reaches too", async () => {
    for (const code of [
      "export const c = (db: any) => db.auth.admin.createUser({});",
      "export const d = (db: any) => db['auth'].signOut();",
      "export const e = (db: any) => { const { auth } = db; return auth; };",
    ]) {
      expect((await refused(code, "lib/probe.ts")).length, code)
        .toBeGreaterThan(0);
    }
  }, 60_000);

  it("lets through the named test helper", async () => {
    expect(await refused(stray, "tests/db/helpers.ts")).toEqual([]);
  }, 60_000);

  // The LINE provider script moved into packages/db (Neon step 5.5): a
  // script of that name here is refused like any other file.
  it("does not let through scripts, the old LINE script's path included", async () => {
    for (const filePath of ["scripts/create-line-provider.mjs", "scripts/probe.mts"]) {
      expect((await refused(stray, filePath)).length, filePath).toBeGreaterThan(0);
    }
  }, 60_000);
});
