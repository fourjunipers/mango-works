/**
 * Inside packages/db only the sign-in helper itself (src/auth) may reach a
 * client's `.auth`; the client factories and the rest may not. Other
 * packages may not at all.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function linter(dir: string) {
  return new ESLint({ cwd: fileURLToPath(new URL(dir, import.meta.url)) });
}

async function refused(eslint: ESLint, filePath: string) {
  const [result] = await eslint.lintText(
    "export const a = async (db: any) => db.auth.getClaims();\n",
    { filePath },
  );
  return result.messages.filter(
    (message) =>
      message.ruleId === "no-restricted-properties" &&
      message.message.includes("@mango/db/auth"),
  );
}

describe("sign-in only through @mango/db/auth, in packages", () => {
  it("allows src/auth and refuses the rest of packages/db", async () => {
    const db = linter("../..");
    expect(await refused(db, "src/auth/server.ts")).toEqual([]);
    expect(await refused(db, "src/auth/browser.ts")).toEqual([]);
    expect((await refused(db, "src/server.ts")).length).toBeGreaterThan(0);
    expect((await refused(db, "src/admin.ts")).length).toBeGreaterThan(0);
  }, 60_000);

  it("leaves .single() allowed in packages/db", async () => {
    const [result] = await linter("../..").lintText(
      "export const a = (q: any) => q.single();\n",
      { filePath: "src/rows.ts" },
    );
    expect(
      result.messages.filter((m) => m.ruleId === "no-restricted-properties"),
    ).toEqual([]);
  }, 60_000);

  it("refuses it in another package", async () => {
    const booking = linter("../../../booking");
    expect((await refused(booking, "src/probe.ts")).length).toBeGreaterThan(0);
  }, 60_000);
});
