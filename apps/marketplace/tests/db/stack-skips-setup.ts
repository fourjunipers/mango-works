// Runs before every database test file (vitest.db.config.mts setupFiles).
// On the new stack: skips the tests named in STACK_SKIPS (each with its
// reason), and fails the file if one of its entries names no test it has,
// so the list never holds a stale entry. On Supabase: nothing.
import { basename } from "node:path";
import { beforeAll, beforeEach } from "vitest";
import { onNewStack } from "@mango/db/testing";
import { STACK_SKIPS } from "./stack-skips";

type Named = {
  name: string;
  suite?: Named;
  tasks?: Named[];
  type?: string;
  filepath?: string;
};

/**
 * "describe > ... > test", without the file. A top-level describe has no
 * `suite` (vitest hangs it off `file`), so the walk stops at the file, not
 * at the first task without a parent.
 */
export function fullName(task: Named): string {
  const names: string[] = [];
  for (let t: Named | undefined = task; t && t.filepath === undefined; t = t.suite)
    names.unshift(t.name);
  return names.join(" > ");
}

/** Every test's full name in a suite, its nested suites included. */
function testsOf(suite: Named): string[] {
  return (suite.tasks ?? []).flatMap((t) =>
    t.type === "suite" ? testsOf(t) : [fullName(t)],
  );
}

if (onNewStack()) {
  let file = "";
  beforeAll(({}, suite) => {
    file = basename(suite.file?.name ?? suite.name);
    const names = new Set(testsOf((suite.file ?? suite) as unknown as Named));
    const stale = STACK_SKIPS.filter(
      (s) => s.file === file && s.test !== "*" && !names.has(s.test),
    );
    if (stale.length)
      throw new Error(
        `tests/db/stack-skips.ts names tests ${file} does not have: ${stale.map((s) => s.test).join("; ")}`,
      );
  });
  beforeEach((context) => {
    const name = fullName(context.task as Named);
    const entry = STACK_SKIPS.find((s) => s.file === file && s.test === name);
    if (entry) context.skip(`Supabase only: ${entry.reason}`);
  });
}
