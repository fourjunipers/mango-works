// Types generated from the new stack equal src/database.types.ts, apart from
// what the plan names (neon-move-plan.md §7.5 stage 2, "Type generation"):
// the graphql_public block, which only Supabase has. The CLI is the pinned
// one (root package.json), with --db-url as the spike ran it (§8a point 8).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { migrate, REPO, stackUrl } from "./helpers.mts";

/** The committed file with Supabase's graphql_public blocks taken out (two: the schema, and its Enums constant). */
export function withoutGraphqlPublic(types: string): string {
  const out = types.replace(
    /^ {2}"graphql_public": \{[\s\S]*?^ {8}\},"platform": \{$/gm,
    '  "platform": {',
  );
  return out;
}

beforeAll(async () => {
  await migrate(stackUrl());
}, 120_000);

describe("generated types", () => {
  it("from the new stack equal database.types.ts, apart from graphql_public", () => {
    const u = new URL(stackUrl());
    u.searchParams.set("sslmode", "disable");
    const generated = execFileSync(
      "npx",
      [
        "supabase",
        "gen",
        "types",
        "typescript",
        "--db-url",
        u.toString(),
        "--schema",
        "public,platform",
      ],
      {
        cwd: REPO,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        shell: process.platform === "win32",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const committed = readFileSync(
      join(REPO, "packages/db/src/database.types.ts"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const expected = withoutGraphqlPublic(committed);
    // Exactly two blocks were taken out, and nothing else changed.
    expect(committed.split('"graphql_public"').length - 1).toBe(2);
    expect(expected).not.toContain("graphql_public");
    expect(generated.replace(/\r\n/g, "\n")).toBe(expected);
  }, 180_000);
});
