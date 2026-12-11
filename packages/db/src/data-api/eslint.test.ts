/**
 * ESLint keeps the Data API's address in one place (neon-move-plan.md,
 * stage 5 build outline, row 5.1): MW_DATA_API_URL is read only in
 * packages/db/src/env.ts, in every workspace, however it is spelled.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RULE = "mango/data-api-url-only";

function linter(dir: string) {
  return new ESLint({ cwd: fileURLToPath(new URL(dir, import.meta.url)) });
}

const db = linter("../..");
const booking = linter("../../../booking");
const platform = linter("../../../../apps/platform");
const marketplace = linter("../../../../apps/marketplace");

async function hits(eslint: ESLint, code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.messages.filter((m) => m.fatal)).toEqual([]);
  return result.messages.filter((m) => m.ruleId === RULE);
}

const READS = {
  member: "export const u = process.env.MW_DATA_API_URL;\n",
  computed: 'export const u = process.env["MW_DATA_API_URL"];\n',
  destructured:
    "const { MW_DATA_API_URL } = process.env;\nexport const u = MW_DATA_API_URL;\n",
  byName:
    "const name = `MW_DATA_API_URL`;\nexport const u = process.env[name];\n",
};

describe("MW_DATA_API_URL is read only in packages/db/src/env.ts", () => {
  it.each(Object.entries(READS))(
    "%s: allowed in src/env.ts",
    async (_, code) => {
      expect(await hits(db, code, "src/env.ts")).toEqual([]);
    },
  );

  it.each(Object.entries(READS))(
    "%s: refused anywhere else in packages/db's source",
    async (_, code) => {
      for (const file of [
        "src/public.ts",
        "src/data-api/client.ts",
        "src/signer/index.ts",
      ])
        expect((await hits(db, code, file)).length).toBeGreaterThan(0);
    },
  );

  it.each(Object.entries(READS))(
    "%s: refused in both apps and in packages/booking",
    async (_, code) => {
      expect((await hits(platform, code, "lib/x.ts")).length).toBeGreaterThan(
        0,
      );
      expect(
        (await hits(platform, code, "app/x/page.tsx")).length,
      ).toBeGreaterThan(0);
      expect(
        (await hits(marketplace, code, "lib/x.ts")).length,
      ).toBeGreaterThan(0);
      expect((await hits(booking, code, "src/x.ts")).length).toBeGreaterThan(0);
    },
  );

  it("refused in the apps' tests too", async () => {
    expect(
      (await hits(platform, READS.member, "tests/db/x.test.ts")).length,
    ).toBeGreaterThan(0);
  });
});
