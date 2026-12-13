// The smoke runner's refusals and its env file (neon-move-plan.md, stage 5
// build outline, row 5.6; K11): it runs only against a Neon branch, named
// as one in its env file, and prints yes or no, never a value.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readSmokeEnvFile } from "./env-file.mts";
import {
  checkBranchTarget,
  checkSmokeTarget,
  LIVE_MARKERS,
  STAGING_MARKERS,
  readinessLines,
  type LiveRun,
  type SmokeTargetInput,
} from "./target.mts";
import * as judge from "../src/smoke/judge.ts";

/** The six live-safe checks (src/smoke/live.ts), as the gate must read them. */
const LIVE_CHECK_IDS = [
  "no_token",
  "anon_read",
  "timeout_anon",
  "timeout_authenticated",
  "timeout_service_role",
  "price_writer_refused",
] as const;

const GOOD: SmokeTargetInput = {
  target: "neon-branch",
  throwaway: "yes",
  switchOn: true,
  apiUrl:
    "https://ep-quiet-sun-a1b2c3d4.apirest.c-2.ap-southeast-1.aws.neon.tech/mango_smoke/rest/v1",
  direct: {
    host: "ep-quiet-sun-a1b2c3d4-pooler.c-2.ap-southeast-1.aws.neon.tech",
    database: "mango_smoke",
  },
  kid: "smoke56-2026-12",
};

/** The live-safe checks of the same run, every one passed. */
const PASSED: LiveRun = {
  ran: true,
  results: LIVE_CHECK_IDS.map((id) => ({ id, pass: true, detail: "ok" })),
};
/** The same run with one live-safe check failed. */
const failed = (id: string): LiveRun => ({
  ran: true,
  results: LIVE_CHECK_IDS.map((x) => ({
    id: x,
    pass: x !== id,
    detail: x === id ? "error PGRST301" : "ok",
  })),
});

const refused = (change: Partial<SmokeTargetInput>) =>
  checkSmokeTarget({ ...GOOD, ...change });

describe("checkSmokeTarget()", () => {
  it("accepts a Neon branch named as one, with a smoke or staging kid", () => {
    expect(checkSmokeTarget(GOOD)).toEqual({ ok: true });
    expect(refused({ kid: "staging-2026-12" })).toEqual({ ok: true });
  });

  it("refuses unless the env file says neon-branch and throwaway", () => {
    expect(refused({ target: undefined }).ok).toBe(false);
    expect(refused({ target: "live" }).ok).toBe(false);
    expect(refused({ throwaway: "no" }).ok).toBe(false);
    expect(refused({ throwaway: undefined }).ok).toBe(false);
  });

  it("refuses with the switch off", () => {
    expect(refused({ switchOn: false })).toEqual({
      ok: false,
      reason: "the sign-in switch is not better-auth: nothing to check",
    });
  });

  it("refuses a live kid, or a kid that names no throwaway environment", () => {
    for (const kid of [
      "live-2026-12",
      "live",
      "prod-2026-12",
      "local-2026-12",
      "",
      null,
    ])
      expect(refused({ kid }).ok).toBe(false);
  });

  it("refuses a Data API that is not Neon's, or not https", () => {
    for (const apiUrl of [
      null,
      "https://mfaqydyoweerlqsgwnay.supabase.co/rest/v1",
      "http://127.0.0.1:56432/rest/v1",
      "http://ep-quiet-sun-a1b2c3d4.apirest.c-2.ap-southeast-1.aws.neon.tech/mango_smoke/rest/v1",
      "https://ep-quiet-sun-a1b2c3d4.apirest.neon.tech.example.com/mango_smoke/rest/v1",
      "https://apirest.c-2.ap-southeast-1.aws.neon.tech/mango_smoke/rest/v1",
    ])
      expect(refused({ apiUrl }).ok).toBe(false);
  });

  it("refuses a direct address on another endpoint or database, or not Neon's", () => {
    expect(
      refused({
        direct: {
          host: "ep-other-moon-99999999-pooler.c-2.ap-southeast-1.aws.neon.tech",
          database: "mango_smoke",
        },
      }).ok,
    ).toBe(false);
    expect(
      refused({ direct: { host: GOOD.direct!.host, database: "neondb" } }).ok,
    ).toBe(false);
    expect(
      refused({ direct: { host: "127.0.0.1", database: "mango_smoke" } }).ok,
    ).toBe(false);
    expect(refused({ direct: null }).ok).toBe(false);
  });

  it("refuses anything that names a live marker, wherever it is", () => {
    expect(LIVE_MARKERS).toContain("mfaqydyoweerlqsgwnay");
    for (const marker of LIVE_MARKERS) {
      expect(
        refused({
          apiUrl: GOOD.apiUrl!.replace("mango_smoke", marker),
          direct: { host: GOOD.direct!.host, database: marker },
        }).ok,
      ).toBe(false);
      expect(
        refused({
          direct: {
            host: GOOD.direct!.host.replace(".c-2.", `.${marker}.`),
            database: "mango_smoke",
          },
        }).ok,
      ).toBe(false);
    }
  });

  it("refusals name no value", () => {
    const r = refused({ apiUrl: "https://secret-host.example.com/rest/v1" });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("secret-host");
  });
});

// The Neon-branch checks leave a lasting shop (the held lock's: audit rows
// keep its tenant), so they run only on a throwaway branch: the runner's own
// gate, then a smoke… kid (never staging's) and no staging marker, whatever
// checkSmokeTarget() lets the live-safe checks do (Mark, 12 Dec 2026).
describe("checkBranchTarget()", () => {
  const branch = (change: Partial<SmokeTargetInput>, live = PASSED) =>
    checkBranchTarget({ ...GOOD, ...change }, live);

  it("accepts a throwaway Neon branch with a smoke kid, once every live-safe check passed", () => {
    expect(checkBranchTarget(GOOD, PASSED)).toEqual({
      ok: true,
      scope: "branch",
    });
  });

  // 5.6 review point 1: nothing else ties the signing key's kid to the
  // database. A passing timeout_authenticated proves the Data API trusts
  // the key, so the branch checks (which write the lasting held-lock shop)
  // run only when every live-safe check passed in the same run.
  it("refuses when any live-safe check failed in the same run, naming it", () => {
    for (const id of LIVE_CHECK_IDS)
      expect(checkBranchTarget(GOOD, failed(id))).toEqual({
        ok: false,
        reason: `the live-safe checks did not all pass in this run (failed: ${id})`,
      });
  });

  it("refuses when the live-safe checks did not run, or not all of them", () => {
    expect(checkBranchTarget(GOOD, undefined)).toEqual({
      ok: false,
      reason: "the live-safe checks did not run in this run",
    });
    expect(checkBranchTarget(GOOD, { ran: false })).toEqual({
      ok: false,
      reason: "the live-safe checks did not run in this run",
    });
    const short: LiveRun = {
      ran: true,
      results: PASSED.ran ? PASSED.results.slice(1) : [],
    };
    expect(checkBranchTarget(GOOD, short)).toEqual({
      ok: false,
      reason: `the live-safe checks did not all run in this run (missing: ${LIVE_CHECK_IDS[0]})`,
    });
  });

  it("the smallest wrong case: a smoke key pointed at an endpoint no marker names yet, its live-safe checks refused", () => {
    // The Data API refuses the key (it is not that branch's), so the
    // authenticated reading fails: the held-lock shop is never written.
    const unmarked = {
      ...GOOD,
      apiUrl: GOOD.apiUrl!.replace("ep-quiet-sun-a1b2c3d4", "ep-live-not-yet-marked"),
      direct: {
        host: GOOD.direct!.host.replace("ep-quiet-sun-a1b2c3d4", "ep-live-not-yet-marked"),
        database: "mango_smoke",
      },
    };
    expect(checkSmokeTarget(unmarked)).toEqual({ ok: true });
    expect(checkBranchTarget(unmarked, failed("timeout_authenticated")).ok).toBe(
      false,
    );
  });

  it("refuses unless the env file says neon-branch and throwaway", () => {
    for (const change of [
      { target: undefined },
      { target: "staging" },
      { throwaway: undefined },
      { throwaway: "no" },
    ])
      expect(branch(change).ok).toBe(false);
  });

  it("refuses a staging kid, though the live-safe checks accept one", () => {
    for (const kid of ["staging-2026-12", "staging", "stagingsmoke"]) {
      expect(refused({ kid }).ok).toBe(true);
      expect(branch({ kid })).toEqual({
        ok: false,
        reason:
          "the held-lock check leaves a shop: only a smoke kid's throwaway branch",
      });
    }
    for (const kid of ["live-2026-12", "", null])
      expect(branch({ kid }).ok).toBe(false);
  });

  it("refuses an address that names staging, wherever it is", () => {
    expect(STAGING_MARKERS).toContain("qafhmdxsodeqkeznafaq");
    for (const marker of STAGING_MARKERS) {
      expect(
        branch({
          apiUrl: GOOD.apiUrl!.replace("mango_smoke", marker),
          direct: { host: GOOD.direct!.host, database: marker },
        }),
      ).toEqual({ ok: false, reason: "an address names staging" });
      expect(
        branch({
          direct: {
            host: GOOD.direct!.host.replace(".c-2.", `.${marker}.`),
            database: "mango_smoke",
          },
        }).ok,
      ).toBe(false);
    }
  });

  it("refuses a host that is not Neon's", () => {
    for (const change of [
      { apiUrl: "http://127.0.0.1:56432/rest/v1" },
      { apiUrl: "https://qafhmdxsodeqkeznafaq.supabase.co/rest/v1" },
      { direct: { host: "127.0.0.1", database: "mango_smoke" } },
      { direct: { host: "db.example.com", database: "mango_smoke" } },
    ])
      expect(branch(change).ok).toBe(false);
  });

  const runner = () =>
    readFileSync(join(import.meta.dirname, "runner.neon.test.mts"), "utf8");

  it("the runner gives runBranchChecks() this gate, made from its own input and the same run's live-safe answer", () => {
    const text = runner();
    expect(text).toMatch(
      /const branchGate = checkBranchTarget\(input!, liveRun\);/,
    );
    expect(text).toMatch(/runBranchChecks\(pool!, branchGate\)/);
    expect(text).not.toMatch(/scope:\s*"branch"/);
    // The live-safe answer is kept before anything about it is asserted, so
    // a failed check still reaches the gate as failed, never as missing.
    expect(text).toMatch(
      /const answer = await runLiveChecks\(\);\s*liveRun = answer;/,
    );
  });

  // 5.6 review point 5: a refused gate (a staging kid, a failed live-safe
  // check) skips the branch checks with the reason; it neither fails the
  // run nor attempts them.
  it("the runner skips the branch checks with the gate's reason when the gate refuses", () => {
    const text = runner();
    expect(text).toMatch(
      /if \(!branchGate\.ok\) \{\s*log\(`the Neon-branch checks: not run \(\$\{branchGate\.reason\}\)`\);\s*ctx\.skip\(branchGate\.reason\);\s*return;\s*\}/,
    );
    const skipAt = text.indexOf("ctx.skip(branchGate.reason)");
    const runAt = text.indexOf("runBranchChecks(pool!, branchGate)");
    expect(skipAt).toBeGreaterThan(0);
    expect(runAt).toBeGreaterThan(skipAt);
    expect(
      branch({ kid: "staging-2026-12" }),
    ).toEqual({
      ok: false,
      reason:
        "the held-lock check leaves a shop: only a smoke kid's throwaway branch",
    });
  });
});

// 5.6 review point 3: the gate's type is declared once.
describe("BranchGate and the live-safe ids", () => {
  it("the gate reads the live list's own ids (judge.ts, re-exported by live.ts)", () => {
    expect(judge.LIVE_CHECK_IDS).toEqual(LIVE_CHECK_IDS);
  });

  it("is declared in one file only", () => {
    const dirs = [
      import.meta.dirname,
      join(import.meta.dirname, "../src/smoke"),
    ];
    const declaring = dirs.flatMap((dir) =>
      readdirSync(dir)
        .filter((f) => /\.m?ts$/.test(f))
        .filter((f) =>
          /type BranchGate\s*=/.test(readFileSync(join(dir, f), "utf8")),
        ),
    );
    expect(declaring).toEqual(["judge.ts"]);
  });
});

describe("readinessLines()", () => {
  it("is yes or no for each part, and never a value", () => {
    const lines = readinessLines(GOOD);
    expect(lines).toEqual([
      "target is neon-branch: yes",
      "marked throwaway: yes",
      "sign-in switch on: yes",
      "Data API address readable: yes",
      "direct address readable: yes",
      "signing key readable: yes",
    ]);
    const none = readinessLines({
      switchOn: false,
      apiUrl: null,
      direct: null,
      kid: null,
    });
    expect(none.every((l) => l.endsWith(": no"))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/ep-quiet|mango_smoke|smoke56/);
  });
});

describe("readSmokeEnvFile()", () => {
  const dir = mkdtempSync(join(tmpdir(), "mw-smoke-env-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const SENTINEL = "SENTINEL-d4f1a9-not-to-be-printed";

  it("reads the entries and prints only yes", () => {
    const path = join(dir, "good.env");
    writeFileSync(
      path,
      `\uFEFFMW_SMOKE_TARGET=neon-branch\nSOME_KEY=${SENTINEL}\n# a comment\n`,
    );
    const log: string[] = [];
    const r = readSmokeEnvFile(path, (l) => log.push(l));
    expect(r).toEqual({
      ok: true,
      entries: { MW_SMOKE_TARGET: "neon-branch", SOME_KEY: SENTINEL },
    });
    expect(log).toEqual(["env file read: yes", "env file parsed: yes"]);
  });

  it("a missing file, a folder, or an empty file: no, and nothing else", () => {
    for (const [path, lines] of [
      [join(dir, "missing.env"), ["env file read: no"]],
      [dir, ["env file read: no"]],
    ] as const) {
      const log: string[] = [];
      expect(readSmokeEnvFile(path, (l) => log.push(l))).toEqual({ ok: false });
      expect(log).toEqual(lines);
    }
    const empty = join(dir, "empty.env");
    writeFileSync(empty, "\n# nothing\n");
    const log: string[] = [];
    expect(readSmokeEnvFile(empty, (l) => log.push(l))).toEqual({ ok: false });
    expect(log).toEqual(["env file read: yes", "env file parsed: no"]);
  });

  it("never prints a value, whatever is in the file", () => {
    const path = join(dir, "odd.env");
    writeFileSync(
      path,
      `A="${SENTINEL}\nB=${SENTINEL}\u0000\nC='${SENTINEL}\n${SENTINEL}\n`,
    );
    const log: string[] = [];
    readSmokeEnvFile(path, (l) => log.push(l));
    expect(log.join("\n")).not.toContain("SENTINEL");
    expect(log.every((l) => /: (yes|no)$/.test(l))).toBe(true);
  });
});
