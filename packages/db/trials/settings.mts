// The one settings call: exposed schemas public, platform; extra search path
// public,extensions. Refuses unless the project id names Mark's trial project
// and the branch id is its "production" branch. Prints only the settings.
import { need } from "./env.mts";
import { APP_DB } from "./env.mts";
const BASE = `https://console.neon.tech/api/v2/projects/${encodeURIComponent(need("NEON_TRIALS_PROJECT_ID"))}`;
async function api(method: string, path: string, body?: unknown) {
  const r = await fetch(BASE + path, {
    method,
    headers: { accept: "application/json", authorization: `Bearer ${need("NEON_TRIALS_API_KEY")}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  let j: any = null;
  try { j = await r.json(); } catch { j = null; }
  return { status: r.status, body: j };
}
const pick = (b: any) => { const s = b?.settings ?? {}; return { db_schemas: s.db_schemas, db_extra_search_path: s.db_extra_search_path, db_max_rows: s.db_max_rows, db_anon_role: s.db_anon_role }; };
const p = await api("GET", "");
const nameOk = p.status === 200 && p.body?.project?.name === "mango-neon-5-0-trials";
const br = await api("GET", "/branches");
const branchOk = br.status === 200 && (br.body?.branches ?? []).some((b: any) => b.id === need("NEON_TRIALS_BRANCH_ID") && b.name === "production");
console.log(`project id names "mango-neon-5-0-trials": ${nameOk ? "yes" : "no"}`);
console.log(`branch id is "production": ${branchOk ? "yes" : "no"}`);
if (!nameOk || !branchOk) { process.exitCode = 1; process.exit(); }
const path = `/branches/${encodeURIComponent(need("NEON_TRIALS_BRANCH_ID"))}/data-api/${APP_DB}`;
const before = await api("GET", path);
console.log("before", before.status, JSON.stringify(pick(before.body)));
if (process.argv.includes("--set")) {
  const t = Date.now();
  const w = await api("PATCH", path, { settings: { db_schemas: ["public", "platform"], db_extra_search_path: "public,extensions" } });
  console.log("patch", w.status, `${Date.now() - t} ms`);
  const after = await api("GET", path);
  console.log("after", after.status, JSON.stringify(pick(after.body)));
}
