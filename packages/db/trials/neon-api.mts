// Neon's API for the trial project only. Refuses unless the project id names
// "mango-neon-5-0-trials" and the branch id is its "production" branch.
import { APP_DB, need } from "./env.mts";
const BASE = () => `https://console.neon.tech/api/v2/projects/${encodeURIComponent(need("NEON_TRIALS_PROJECT_ID"))}`;
export async function neonApi(method: string, path: string, body?: unknown) {
  const r = await fetch(BASE() + path, {
    method,
    headers: { accept: "application/json", authorization: `Bearer ${need("NEON_TRIALS_API_KEY")}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  let j: any = null;
  try { j = await r.json(); } catch { j = null; }
  return { status: r.status, body: j };
}
let checked = false;
export async function checkProject() {
  if (checked) return;
  const p = await neonApi("GET", "");
  const br = await neonApi("GET", "/branches");
  const ok = p.body?.project?.name === "mango-neon-5-0-trials" &&
    (br.body?.branches ?? []).some((b: any) => b.id === need("NEON_TRIALS_BRANCH_ID") && b.name === "production");
  if (!ok) throw new Error("refused: the project id or branch id is not the trial project's production branch");
  checked = true;
}
export async function refresh() {
  await checkProject();
  const t = Date.now();
  const r = await neonApi("PATCH", `/branches/${encodeURIComponent(need("NEON_TRIALS_BRANCH_ID"))}/data-api/${APP_DB}`, {});
  return { status: r.status, ms: Date.now() - t };
}
