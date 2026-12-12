// Before the load: (1) the project id names Mark's trial project, and the
// branch id is its "production" branch; (2) the address the runner will use
// for "staging", resolved by the runner's own parseTarget(), is the trial
// database and nothing else; (3) no STAGING_* or SUPABASE_* variable from
// elsewhere is in this shell or reaches the runner. Prints yes/no only.
import { parseTarget } from "../migrate/targets.mts";
import { env, need } from "./env.mts";
import { runnerEnv } from "./runner-env.mts";

const PROJECT_NAME = "mango-neon-5-0-trials";
const BRANCH_NAME = "production";
const lines: [string, boolean][] = [];
const yes = (label: string, f: () => boolean | Promise<boolean>) =>
  Promise.resolve()
    .then(f)
    .catch(() => false)
    .then((ok) => void lines.push([label, ok]));

async function neon(path: string): Promise<any> {
  const r = await fetch(`https://console.neon.tech/api/v2/projects/${encodeURIComponent(need("NEON_TRIALS_PROJECT_ID"))}${path}`, {
    headers: { accept: "application/json", authorization: `Bearer ${need("NEON_TRIALS_API_KEY")}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error();
  return r.json();
}

await yes(`project id names "${PROJECT_NAME}"`, async () => (await neon("")).project?.name === PROJECT_NAME);
await yes(`branch id is the project's "${BRANCH_NAME}" branch`, async () => {
  const b = (await neon("/branches")).branches ?? [];
  return b.some((x: any) => x.id === need("NEON_TRIALS_BRANCH_ID") && x.name === BRANCH_NAME);
});

const re = runnerEnv();
let t: ReturnType<typeof parseTarget> | null = null;
try {
  t = parseTarget("staging", re);
} catch {
  t = null;
}
await yes("runner resolves the staging label", () => !!t);
await yes("runner's address equals NEON_TRIALS_OWNER_URL", () => re.NEON_STAGING_DATABASE_URL === need("NEON_TRIALS_OWNER_URL") && t!.secrets[0] === need("NEON_TRIALS_OWNER_URL"));
await yes("runner's parsed host/user/database are the owner URL's", () => {
  const u = new URL(need("NEON_TRIALS_OWNER_URL"));
  return t!.connection.host === u.hostname && t!.connection.user === decodeURIComponent(u.username) && t!.connection.database === "mango_trials";
});
await yes("host ends in .neon.tech, no -pooler", () => t!.host.endsWith(".neon.tech") && !t!.host.split(".")[0].endsWith("-pooler"));
await yes("refresh goes to the trial project and branch", () => t!.neon!.projectId === need("NEON_TRIALS_PROJECT_ID") && t!.neon!.branchId === need("NEON_TRIALS_BRANCH_ID"));
await yes("contains neither qafhmdxsodeqkeznafaq nor mfaqydyoweerlqsgwnay", () => {
  const all = JSON.stringify([re.NEON_STAGING_DATABASE_URL, t!.host, t!.neon, Object.values(env)]);
  return !/qafhmdxsodeqkeznafaq|mfaqydyoweerlqsgwnay/.test(all);
});
await yes("no STAGING_* or SUPABASE_* variable in this shell", () => !Object.keys(process.env).some((k) => /STAGING|SUPABASE/i.test(k)));
await yes("runner gets no STAGING/SUPABASE variable but NEON_STAGING_{DATABASE_URL,API_KEY,PROJECT_ID,BRANCH_ID}", () =>
  Object.keys(re).filter((k) => /STAGING|SUPABASE/i.test(k)).sort().join() === "NEON_STAGING_API_KEY,NEON_STAGING_BRANCH_ID,NEON_STAGING_DATABASE_URL,NEON_STAGING_PROJECT_ID");

for (const [l, ok] of lines) console.log(`${l}: ${ok ? "yes" : "no"}`);
process.exitCode = lines.every(([, ok]) => ok) ? 0 : 1;
