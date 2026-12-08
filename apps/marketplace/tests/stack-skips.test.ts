// The new stack's skip list (tests/db/stack-skips.ts) stays closed and
// current, without a database: each entry names a database test file there
// is, and each of its names (its describe blocks and the test) is written in
// that file. tests/db/stack-skips-setup.ts checks the same against the
// collected tests when the file runs on the new stack.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STACK_SKIPS } from "./db/stack-skips";

const DB = join(import.meta.dirname, "db");

describe("the new stack's skip list", () => {
  it.each(STACK_SKIPS.map((s) => [`${s.file}: ${s.test}`, s] as const))(
    "%s still names a test there is, with a reason",
    (_, s) => {
      expect(existsSync(join(DB, s.file)), s.file).toBe(true);
      expect(s.reason.trim().length).toBeGreaterThan(20);
      if (s.test === "*") return;
      const text = readFileSync(join(DB, s.file), "utf8");
      for (const name of s.test.split(" > "))
        expect(text.includes(JSON.stringify(name)), name).toBe(true);
    },
  );

  it("names each test once", () => {
    const keys = STACK_SKIPS.map((s) => `${s.file} ${s.test}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
