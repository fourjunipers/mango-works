// Guarantees: the runner never targets Supabase (refused by host before any
// connection); a target is always named; the lock is taken on Neon's direct
// connection, never the pooler; live is refused unless the checkout is on main
// at origin/main, fetched first.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertLiveOnMain,
  parseTarget,
  refuseSupabaseHost,
} from "./targets.mts";

const NEON_HOST = "ep-cool-darkness-a1b2c3d4.ap-southeast-1.aws.neon.tech";
const neonEnv = (url: string, prefix = "NEON_STAGING") => ({
  [`${prefix}_DATABASE_URL`]: url,
  [`${prefix}_API_KEY`]: "napi_test_key_123",
  [`${prefix}_PROJECT_ID`]: "proj-1",
  [`${prefix}_BRANCH_ID`]: "br-1",
});

describe("Supabase hosts are refused", () => {
  it.each([
    "db.mfaqydyoweerlqsgwnay.supabase.co",
    "aws-0-ap-southeast-1.pooler.supabase.com",
    "supabase.co",
    "supabase.com",
    "x.supabase.in",
    "x.supabase.net",
    "x.supabase.red",
    // look-alikes
    "DB.MFAQYDYOWEERLQSGWNAY.SUPABASE.CO",
    "db.abc.supabase.co.",
    "[db.abc.supabase.co]",
    "supabase.co.example.com",
    "my-supabase-db.example.com",
    "db.abc.supaBase.co",
  ])("%s", (host) => {
    expect(() => refuseSupabaseHost(host)).toThrow(/Supabase/);
  });

  it.each(["localhost", "127.0.0.1", NEON_HOST])(
    "lets %s through this check",
    (host) => {
      expect(() => refuseSupabaseHost(host)).not.toThrow();
    },
  );

  it.each([
    [
      "staging",
      "NEON_STAGING",
      "postgresql://u:secret@db.abc.supabase.co:5432/postgres",
    ],
    [
      "live",
      "NEON_LIVE",
      "postgresql://u:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
    ],
    [
      "staging",
      "NEON_STAGING",
      "postgresql://u:secret@x/postgres?host=db.abc.supabase.co",
    ],
    [
      "staging",
      "NEON_STAGING",
      "postgresql://u:secret@DB.ABC.SUPABASE.CO./postgres",
    ],
  ])("as a %s target", (name, prefix, url) => {
    expect(() => parseTarget(name, neonEnv(url, prefix))).toThrow(/Supabase/);
  });

  it("as a local target", () => {
    expect(() =>
      parseTarget("local", {
        MIGRATE_LOCAL_DATABASE_URL:
          "postgresql://u:secret@db.abc.supabase.co:5432/postgres",
      }),
    ).toThrow(/Supabase/);
  });
});

describe("a target", () => {
  it.each([undefined, "", "supabase", "production", "LOCAL"])(
    "must be named local, staging or live (not %j)",
    (name) => {
      expect(() => parseTarget(name, {})).toThrow(/target/);
    },
  );

  it("local is loopback only", () => {
    expect(
      parseTarget("local", {
        MIGRATE_LOCAL_DATABASE_URL: "postgresql://u:p@127.0.0.1:55017/mw",
      }),
    ).toMatchObject({
      name: "local",
      kind: "local",
      host: "127.0.0.1",
      port: 55017,
      database: "mw",
    });
    for (const host of ["10.0.0.5", "example.com", NEON_HOST])
      expect(() =>
        parseTarget("local", {
          MIGRATE_LOCAL_DATABASE_URL: `postgresql://u:p@${host}/mw`,
        }),
      ).toThrow(/loopback/);
  });

  it("needs its connection named, with a host", () => {
    expect(() => parseTarget("local", {})).toThrow(
      /MIGRATE_LOCAL_DATABASE_URL/,
    );
    expect(() =>
      parseTarget("local", { MIGRATE_LOCAL_DATABASE_URL: "postgresql:///mw" }),
    ).toThrow(/host/);
  });

  it("a Neon target reads its four settings", () => {
    const t = parseTarget(
      "staging",
      neonEnv(`postgresql://owner:secret@${NEON_HOST}/neondb?sslmode=require`),
    );
    expect(t).toMatchObject({
      name: "staging",
      kind: "neon",
      host: NEON_HOST,
      database: "neondb",
      ssl: true,
      neon: {
        apiBase: "https://console.neon.tech/api/v2",
        apiKey: "napi_test_key_123",
        projectId: "proj-1",
        branchId: "br-1",
        database: "neondb",
        endpointId: "ep-cool-darkness-a1b2c3d4",
      },
    });
    expect(t.secrets).toEqual(
      expect.arrayContaining(["secret", "napi_test_key_123"]),
    );
    for (const key of [
      "NEON_STAGING_API_KEY",
      "NEON_STAGING_PROJECT_ID",
      "NEON_STAGING_BRANCH_ID",
    ]) {
      const env = neonEnv(`postgresql://owner:secret@${NEON_HOST}/neondb`);
      delete env[key];
      expect(() => parseTarget("staging", env)).toThrow(key);
    }
  });

  it("a Neon target is a Neon host", () => {
    for (const host of ["127.0.0.1", "example.com", "neon.tech.example.com"])
      expect(() =>
        parseTarget("staging", neonEnv(`postgresql://u:p@${host}/neondb`)),
      ).toThrow(/neon\.tech/);
  });

  it("a Neon target is the direct connection, never the pooler", () => {
    const pooled = NEON_HOST.replace(
      "ep-cool-darkness-a1b2c3d4",
      "ep-cool-darkness-a1b2c3d4-pooler",
    );
    expect(() =>
      parseTarget(
        "live",
        neonEnv(`postgresql://u:p@${pooled}/neondb`, "NEON_LIVE"),
      ),
    ).toThrow(/pooler/);
  });

  it("Neon's API address may be changed only to a loopback address (the tests' fake server)", () => {
    const env = {
      ...neonEnv(`postgresql://u:p@${NEON_HOST}/neondb`),
      NEON_API_BASE: "http://127.0.0.1:4010/api/v2",
    };
    expect(parseTarget("staging", env).neon!.apiBase).toBe(
      "http://127.0.0.1:4010/api/v2",
    );
    expect(() =>
      parseTarget("staging", {
        ...env,
        NEON_API_BASE: "https://evil.example.com/api/v2",
      }),
    ).toThrow(/NEON_API_BASE/);
  });

  it("staging settings never serve live", () => {
    expect(() =>
      parseTarget(
        "live",
        neonEnv(`postgresql://u:p@${NEON_HOST}/neondb`, "NEON_STAGING"),
      ),
    ).toThrow(/NEON_LIVE_DATABASE_URL/);
  });
});

// 30 s for every test here: each builds repositories in its body (git init, a
// commit, a push, some a clone and a fetch), and the first git test of a full
// package run on Windows took over the default 5 s.
describe(
  "live is refused unless the checkout is on main, at origin/main",
  { timeout: 30_000 },
  () => {
    // A repository with an origin (a bare one beside it) that main was pushed to.
    function repo(
      branch: string,
      {
        dirty = false,
        detached = false,
        origin = true,
      }: { dirty?: boolean; detached?: boolean; origin?: boolean } = {},
    ): { dir: string; git: (...args: string[]) => string; bare: string } {
      const root = mkdtempSync(join(tmpdir(), "mw-migrate-git-"));
      const dir = join(root, "work");
      const bare = join(root, "origin.git");
      mkdirSync(dir);
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: dir,
          stdio: "pipe",
          encoding: "utf8",
        });
      git("init", "-q", "-b", "main");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "test");
      mkdirSync(join(dir, "supabase/migrations"), { recursive: true });
      writeFileSync(
        join(dir, "supabase/migrations/20260101000100_a.sql"),
        "select 1;\n",
      );
      git("add", ".");
      git("commit", "-q", "-m", "one");
      if (origin) {
        execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare], {
          stdio: "pipe",
        });
        git("remote", "add", "origin", bare);
        git("push", "-q", "origin", "main");
      }
      if (branch !== "main") git("checkout", "-q", "-b", branch);
      if (detached) git("checkout", "-q", "--detach");
      if (dirty)
        writeFileSync(
          join(dir, "supabase/migrations/20260101000200_b.sql"),
          "select 2;\n",
        );
      return { dir, git, bare };
    }

    it("on main at origin/main: allowed", () => {
      expect(() => assertLiveOnMain("live", repo("main").dir)).not.toThrow();
    });

    it("on another branch: refused", () => {
      expect(() =>
        assertLiveOnMain("live", repo("platform/some-branch").dir),
      ).toThrow(/live runs only from main/);
    });

    it("detached: refused", () => {
      expect(() =>
        assertLiveOnMain("live", repo("main", { detached: true }).dir),
      ).toThrow(/live runs only from main/);
    });

    it("on main with a migration that is not committed: refused", () => {
      expect(() =>
        assertLiveOnMain("live", repo("main", { dirty: true }).dir),
      ).toThrow(/commit/);
    });

    // Fable's review of PR 158, A: live first fetches origin's main, then
    // refuses unless HEAD is exactly origin/main.
    it("on main with a commit origin does not have: refused", () => {
      const r = repo("main");
      writeFileSync(join(r.dir, "local.txt"), "x\n");
      r.git("add", ".");
      r.git("commit", "-q", "-m", "not pushed");
      expect(() => assertLiveOnMain("live", r.dir)).toThrow(/origin\/main/);
    });

    it("on main behind origin/main (fetched first, so a stale checkout is seen): refused", () => {
      const r = repo("main");
      // Someone else pushes to origin's main; this checkout has not fetched.
      const other = join(r.dir, "..", "other");
      execFileSync("git", ["clone", "-q", r.bare, other], { stdio: "pipe" });
      const og = (...args: string[]) =>
        execFileSync("git", args, { cwd: other, stdio: "pipe" });
      og("config", "user.email", "test@example.com");
      og("config", "user.name", "test");
      writeFileSync(join(other, "theirs.txt"), "y\n");
      og("add", ".");
      og("commit", "-q", "-m", "theirs");
      og("push", "-q", "origin", "main");
      expect(() => assertLiveOnMain("live", r.dir)).toThrow(/origin\/main/);
    });

    it("with no origin to fetch from: refused", () => {
      expect(() =>
        assertLiveOnMain("live", repo("main", { origin: false }).dir),
      ).toThrow(/origin/);
    });

    it("staging and local may run from any branch, with no fetch", () => {
      expect(() =>
        assertLiveOnMain("staging", repo("feature", { origin: false }).dir),
      ).not.toThrow();
      expect(() =>
        assertLiveOnMain("local", repo("feature", { origin: false }).dir),
      ).not.toThrow();
    });
  },
);
