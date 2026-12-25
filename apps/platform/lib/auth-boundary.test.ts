/**
 * Sign-in goes through one helper (root CLAUDE.md, the Neon rules):
 * `@mango/db/auth/*`. The lint rule refuses any `.auth` reach into a client
 * in this app, so a sign-in, session or "who is this" call can't be made
 * around the helper. Test and e2e helpers and scripts on the short named
 * list in eslint.config.mjs are the only exceptions.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({
  cwd: fileURLToPath(new URL("..", import.meta.url)),
});

async function refused(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter(
    (message) =>
      message.ruleId === "no-restricted-properties" &&
      message.message.includes("@mango/db/auth"),
  );
}

const strays = [
  "export const a = async (db: any) => db.auth.getClaims();",
  "export const b = async (db: any) => db.auth.signOut();",
  "export const c = (db: any) => db.auth.admin.deleteUser('x');",
  "export const d = (db: any) => db['auth'].getUser();",
  "export const e = (db: any) => { const { auth } = db; return auth; };",
];

describe("sign-in only through @mango/db/auth", () => {
  it("refuses a stray .auth call in a page, a route, a lib file and a component", async () => {
    for (const filePath of [
      "app/[tenant]/probe.tsx",
      "app/auth/probe/route.ts",
      "lib/probe.ts",
      "components/probe.tsx",
      "proxy.ts",
    ]) {
      for (const code of strays) {
        expect((await refused(code, filePath)).length, `${filePath}: ${code}`)
          .toBeGreaterThan(0);
      }
    }
    // Its own limit: the first to run, so it loads ESLint and all its rules.
  }, 120_000);

  it("still refuses .single() alongside it", async () => {
    const [result] = await eslint.lintText(
      "export const a = (q: any) => q.single();",
      { filePath: "lib/probe.ts" },
    );
    expect(
      result.messages.some((m) => m.ruleId === "no-restricted-properties"),
    ).toBe(true);
  }, 60_000);

  it("lets through the named test, e2e and script helpers", async () => {
    for (const filePath of [
      "tests/db/helpers.ts",
      "tests/db/security-audit.test.ts",
      "e2e/shop-settings.ts",
      "scripts/seed.mts",
      "scripts/load-bsr-pricing.mts",
    ]) {
      expect(await refused(strays[0], filePath), filePath).toEqual([]);
    }
  }, 60_000);

  it("does not let through other test or e2e files", async () => {
    // scripts/create-line-provider.mjs moved into packages/db (Neon step
    // 5.5): a file of that name here is refused like any other.
    for (const filePath of [
      "tests/db/probe.test.ts",
      "e2e/probe.spec.ts",
      "scripts/create-line-provider.mjs",
    ]) {
      expect((await refused(strays[0], filePath)).length, filePath)
        .toBeGreaterThan(0);
    }
  }, 60_000);
});
