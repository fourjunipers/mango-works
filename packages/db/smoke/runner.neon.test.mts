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
  type BranchGate,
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
const gates: { branch?: BranchGate } = {};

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
  const input = {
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
  const branchGate = checkBranchTarget(input);
  log(
    `throwaway branch for the held-lock shop (smoke kid, no staging marker): ${branchGate.ok ? "yes" : "no"}`,
  );
  gates.branch = branchGate;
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
    expect(answer.ran).toBe(true);
    if (!answer.ran) return;
    print(answer.results);
    expect(answer.results.filter((r) => !r.pass).map((r) => r.id)).toEqual([]);
  });

  it("the Neon-branch checks", async () => {
    const { runBranchChecks } = await import("../src/smoke/branch-only.ts");
    const branchGate = gates.branch!;
    const results = await runBranchChecks(pool!, branchGate);
    print(results);
    expect(results.filter((r) => !r.pass).map((r) => r.id)).toEqual([]);
  });
});
