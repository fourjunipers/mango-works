import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The CI workflows (security audit, 19 Nov 2026): the token they run with
 * only reads the repository, and every action is pinned to a commit. A tag
 * such as v4 can be moved to other code; a commit can't.
 */
const folder = fileURLToPath(
  new URL("../../../.github/workflows/", import.meta.url),
);
const workflows = readdirSync(folder)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: readFileSync(folder + name, "utf8") }));

describe("GitHub workflows", () => {
  it("there is at least one", () => {
    expect(workflows.length).toBeGreaterThan(0);
  });

  it.each(workflows)("$name: the token only reads", ({ text }) => {
    expect(text).toMatch(/^permissions:\n {2}contents: read\n(?! {2}\S)/m);
    expect(text).not.toMatch(/^\s*permissions:\s*write-all/m);
    expect(text).not.toMatch(/:\s*write\s*$/m);
  });

  it.each(workflows)("$name: every action is pinned to a commit", ({ text }) => {
    const uses = [...text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses)
      expect(action, action).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
  });
});

// The papers' pictures are compared: a runner that changes under them
// ("latest") would change them all.
describe("the papers job", () => {
  const ci = workflows.find((w) => w.name === "ci.yml")!.text;
  const job = /^ {2}papers:\n[\s\S]*?(?=^ {2}(?:#|[a-z-]+:$))/m.exec(ci)?.[0] ?? "";

  it("runs on one named Linux version, not the latest", () => {
    expect(job).toMatch(/^ {4}runs-on: ubuntu-\d\d\.\d\d$/m);
  });

  it("compares the content, draws in the built app and compares pictures", () => {
    for (const step of ["tests/papers", "test:papers-built", "papers-compare.mts"])
      expect(job).toContain(step);
  });
});
