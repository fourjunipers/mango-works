/**
 * Every allPages() and keysetPages() call asks for the exact count on its
 * read (`pagedReads` in @mango/config/eslint/boundaries, set by nextApp()
 * for both apps; issue 221, issue 229). The client's types cannot tell
 * whether a read asked for it, and the count is how a page cut below 1,000
 * rows is told from the last one.
 */
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const apps = {
  platform: new ESLint({
    cwd: fileURLToPath(new URL("../../../apps/platform", import.meta.url)),
  }),
  marketplace: new ESLint({
    cwd: fileURLToPath(new URL("../../../apps/marketplace", import.meta.url)),
  }),
};

async function refused(eslint: ESLint, code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.messages.filter((m) => m.fatal)).toEqual([]);
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

const all = (options: string) => `import { allPages } from "@mango/db/paged";
declare const db: any;
export const read = () =>
  allPages((from, to) =>
    db.from("shops").select("id"${options}).order("id").range(from, to),
  );
`;

const keyset = (options: string) => `import { keysetPages } from "@mango/db/paged";
declare const db: any;
export const read = () =>
  keysetPages((after, size) => {
    const q = db.from("shops").select("id"${options}).order("id").limit(size);
    return after ? q.gt("id", after) : q;
  });
`;

const files = {
  platform: ["lib/probe.ts", "app/[tenant]/fleet/probe.ts", "tests/db/probe.test.ts"],
  marketplace: ["lib/probe.ts", "app/admin/probe.tsx", "tests/db/probe.test.ts"],
};

describe.each(Object.keys(apps) as (keyof typeof apps)[])(
  "%s: paged reads ask for the exact count (lint)",
  (app) => {
    it.each(files[app])(
      "%s: refuses allPages() and keysetPages() without it",
      async (file) => {
        for (const code of [
          all(""),
          all(`, { count: "planned" }`),
          keyset(""),
          keyset(`, { count: "estimated" }`),
        ])
          expect(await refused(apps[app], code, file)).toHaveLength(1);
      },
      60_000,
    );

    it.each(files[app])("%s: lets them through with it", async (file) => {
      expect(await refused(apps[app], all(`, { count: "exact" }`), file)).toEqual([]);
      expect(await refused(apps[app], keyset(`, { count: "exact" }`), file)).toEqual([]);
    }, 60_000);
  },
);
