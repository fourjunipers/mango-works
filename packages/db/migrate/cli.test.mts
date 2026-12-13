// The command line: a target is always named (no default), Supabase is refused
// before any connection, live is refused off main, and nothing it prints holds
// a connection string or a key.
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CLI = join(import.meta.dirname, "cli.mts");
const REPO = join(import.meta.dirname, "../../..");

function cli(args: string[], env: Record<string, string> = {}) {
  // Only what the runner reads, so the developer's own variables never leak in.
  const base: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    SYSTEMROOT: process.env.SYSTEMROOT ?? "",
  };
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO,
    env: { ...base, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

// 60 s, above the child's own 30 s: a slow start of Node passes, and a hung child is reported by spawnSync's limit.
describe("the command line", { timeout: 60_000 }, () => {
  it("with no target: refused, with the usage", () => {
    const r = cli([]);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/--target/);
  });

  it.each([
    ["--target"],
    ["--target", "supabase"],
    ["--target=production"],
    ["--dry-run"],
    ["--target", "local", "--force"],
  ])("%j: refused", (...args) => {
    expect(cli(args).code).toBe(2);
  });

  it("a Supabase address is refused before connecting, and never printed", () => {
    const secret = "pw-should-never-print";
    const url = `postgresql://postgres.abcd:${secret}@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`;
    const r = cli(["--target", "staging"], {
      NEON_STAGING_DATABASE_URL: url,
      NEON_STAGING_API_KEY: "napi_never_print",
      NEON_STAGING_PROJECT_ID: "p",
      NEON_STAGING_BRANCH_ID: "b",
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Supabase/);
    expect(r.out).not.toContain(secret);
    expect(r.out).not.toContain("napi_never_print");
    expect(r.out).not.toContain("pooler.supabase.com:6543/postgres");
  });

  it("live is refused when this checkout is not on main", () => {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: REPO,
      encoding: "utf8",
    }).trim();
    const r = cli(["--target", "live"]);
    expect(r.code).toBe(1);
    if (branch !== "main") expect(r.out).toMatch(/live runs only from main/);
  });

  it("checksums lists every migration with its version, name and checksum", () => {
    const r = cli(["checksums"]);
    expect(r.code).toBe(0);
    const list = JSON.parse(r.out) as {
      version: string;
      name: string;
      checksum: string;
    }[];
    expect(list.length).toBeGreaterThanOrEqual(87);
    expect(list[0]).toEqual({
      version: expect.stringMatching(/^\d{14}$/),
      name: expect.any(String),
      checksum: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });
});
