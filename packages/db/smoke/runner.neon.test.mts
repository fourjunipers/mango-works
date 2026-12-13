// The smoke runner (neon-move-plan.md, stage 5 build outline, row 5.6):
// the live-safe checks (src/smoke/live.ts) and the Neon-branch checks
// (src/smoke/branch-only.ts) against a Neon branch, through the real
// factories, the real signer and the direct entry, with the switch on.
//
//   npm run test:smoke -w @mango/db
//
// The env file is the repo root's .env.smoke (MW_SMOKE_ENV_FILE to name
// another), never committed. It holds that branch's own key, never live's
// (K11). It is read and parsed inside try and reported as yes or no; then
// the target is checked (target.mts) and anything short of a Neon branch
// named as one is refused before a call is sent. Nothing printed holds a
// value from the file, an address or a key: each result is an id, pass or
// FAIL, and a detail built from a status, a code, a role or a count.
//
// The authenticated reading and (d) sign a user token for a random id
// (no such user is needed: request_settings() reports the claims, and
// cancel_rental is refused 42501 before it runs).
//
// The Neon-branch checks write (the held-lock shop, kept), so they run only
// when checkBranchTarget() lets them, and that asks for every live-safe check
// of this same run to have passed (5.6 review point 1: a passing
// timeout_authenticated proves the Data API trusts this key). Otherwise, or
// with a staging kid, the second test is skipped with the gate's reason
// (point 5), never attempted and never failed.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkedSession } from "../src/auth/checked.ts";
import { signInProvider } from "../src/auth/switch.ts";
import {
  directAddress,
  directPool,
  type DirectPool,
} from "../src/direct/index.ts";
import { dataApiUrl } from "../src/env.ts";
import { readSmokeEnvFile } from "./env-file.mts";
import {
  checkBranchTarget,
  checkSmokeTarget,
  readinessLines,
  type LiveRun,
  type SmokeTargetInput,
} from "./target.mts";

const state = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => {
    throw new Error("the smoke runner reads no cookies");
  },
}));
vi.mock("../src/auth/server.ts", () => ({
  getSessionUser: async () => state.session,
}));

const REPO = join(import.meta.dirname, "../../..");
const ENV_FILE = process.env.MW_SMOKE_ENV_FILE || join(REPO, ".env.smoke");
const log = (line: string) => console.log(`smoke: ${line}`);

let pool: DirectPool | undefined;
let input: SmokeTargetInput | undefined;
/** This run's live-safe answer, kept by the first test before it asserts. */
let liveRun: LiveRun;

beforeAll(async () => {
  const file = readSmokeEnvFile(ENV_FILE, log);
  if (!file.ok) throw new Error("smoke: refused: the env file can't be used");
  for (const [name, value] of Object.entries(file.entries))
    vi.stubEnv(name, value);

  let switchOn = false;
  try {
    switchOn = signInProvider() === "better-auth";
  } catch {
    switchOn = false;
  }
  let apiUrl: string | null = null;
  try {
    apiUrl = dataApiUrl();
  } catch {
    apiUrl = null;
  }
  const address = directAddress();
  const direct = address.ok
    ? {
        host: address.config.host ?? "",
        database: address.config.database ?? "",
      }
    : null;
  let kid: string | null = null;
  try {
    kid = (await import("../src/signer/index.ts")).signingKid();
  } catch {
    kid = null;
  }
  input = {
    target: process.env.MW_SMOKE_TARGET,
    throwaway: process.env.MW_SMOKE_THROWAWAY,
    switchOn,
    apiUrl,
    direct,
    kid,
  };
  for (const line of readinessLines(input)) log(line);
  const target = checkSmokeTarget(input);
  if (!target.ok) throw new Error(`smoke: refused: ${target.reason}`);
  log("target is a Neon branch named as one: yes");
  if (!address.ok) throw new Error("smoke: refused: no direct address");
  pool = directPool(address.config, { max: 4 });
});

afterAll(async () => {
  await pool?.end();
  vi.unstubAllEnvs();
});

const print = (results: { id: string; pass: boolean; detail: string }[]) => {
  for (const r of results)
    log(`${r.id}: ${r.pass ? "pass" : "FAIL"} (${r.detail})`);
};

describe("the smoke checks on a Neon branch", () => {
  it("the live-safe checks", async () => {
    state.session = checkedSession({ id: randomUUID(), email: null });
    const { runLiveChecks } = await import("../src/smoke/live.ts");
    const answer = await runLiveChecks();
    liveRun = answer;
    expect(answer.ran).toBe(true);
    if (!answer.ran) return;
    print(answer.results);
    expect(answer.results.filter((r) => !r.pass).map((r) => r.id)).toEqual([]);
  });

  it("the Neon-branch checks", async (ctx) => {
    const branchGate = checkBranchTarget(input!, liveRun);
    log(
      `the Neon-branch checks may run (smoke kid, no staging marker, every live-safe check passed in this run): ${branchGate.ok ? "yes" : "no"}`,
    );
    if (!branchGate.ok) {
      log(`the Neon-branch checks: not run (${branchGate.reason})`);
      ctx.skip(branchGate.reason);
      return;
    }
    const { runBranchChecks } = await import("../src/smoke/branch-only.ts");
    const results = await runBranchChecks(pool!, branchGate);
    print(results);
    expect(results.filter((r) => !r.pass).map((r) => r.id)).toEqual([]);
  });
});
