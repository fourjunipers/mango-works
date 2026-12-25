// allPages()'s own cases moved with it to packages/db/src/paged.test.ts
// (issue 229).
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The client's types cannot tell whether a read asked for its count, so the
 * lint rule (`pagedReads`, @mango/config/eslint/boundaries) checks every allPages() call for
 * `count: "exact"`.
 */
describe("allPages: every call asks for the exact count (lint)", () => {
  const eslint = new ESLint({
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  });
  const refused = async (code: string, filePath = "lib/probe.ts") => {
    const [result] = await eslint.lintText(code, { filePath });
    return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
  };
  const call = (options: string) => `import { allPages } from "@mango/db/paged";
declare const db: any;
export const read = () =>
  allPages((from, to) =>
    db.from("units").select("id"${options}).order("id").range(from, to),
  );
`;

  it("refuses a call whose read does not ask for the count", async () => {
    expect(await refused(call(""))).toHaveLength(1);
    expect(await refused(call(`, { count: "planned" }`))).toHaveLength(1);
    expect(
      await refused(call(""), "app/[tenant]/fleet/probe.ts"),
    ).toHaveLength(1);
    // Its own limit: the first to run, so it loads ESLint and all its rules.
  }, 120_000);

  it("lets through a call that asks for it", async () => {
    expect(await refused(call(`, { count: "exact" }`))).toEqual([]);
  }, 60_000);
});
