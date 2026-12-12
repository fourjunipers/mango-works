// The smoke runner's refusals and its env file (neon-move-plan.md, stage 5
// build outline, row 5.6; K11): it runs only against a Neon branch, named
// as one in its env file, and prints yes or no, never a value.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readSmokeEnvFile } from "./env-file.mts";
import {
  checkSmokeTarget,
  LIVE_MARKERS,
  readinessLines,
  type SmokeTargetInput,
} from "./target.mts";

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
