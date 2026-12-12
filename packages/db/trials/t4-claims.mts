// Item (4), the claims half, as the owner on the pooled address (the role
// half is refused, t4-pooled.mts): set_config('request.jwt.claims', ..., true)
// inside a transaction makes app_role() answer service_role, and is gone
// after commit and after rollback on the same backend. Writes results/t4-claims.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownerClient } from "./db.mts";
const out: Record<string, unknown> = {};
const STATE = `select current_user as role, pg_backend_pid() as pid,
  coalesce(nullif(current_setting('request.jwt.claims', true), ''), '(empty)') as claims,
  coalesce(platform_private.app_role(), '(null)') as app_role`;
for (const end of ["commit", "rollback"]) {
  const c = ownerClient({ pooled: true });
  await c.connect();
  const runs: any[] = [];
  for (let i = 0; i < 25; i++) {
    await c.query("begin");
    const before = (await c.query(STATE)).rows[0];
    await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    const inside = (await c.query(STATE)).rows[0];
    await c.query(end);
    const after = (await c.query(STATE)).rows[0];
    runs.push({ before: before.app_role, inside: inside.app_role, after, same: after.pid === inside.pid });
  }
  await c.end();
  const same = runs.filter((r) => r.same);
  const res = {
    insideBeforeSetConfig: [...new Set(runs.map((r) => r.before))],
    insideAfterSetConfig: [...new Set(runs.map((r) => r.inside))],
    sameBackendAfter: `${same.length} of ${runs.length}`,
    afterOnSameBackend: [...new Set(same.map((r) => `${r.after.role} / ${r.after.claims} / ${r.after.app_role}`))],
    afterAnyBackend: [...new Set(runs.map((r) => `${r.after.role} / ${r.after.claims} / ${r.after.app_role}`))],
  };
  out[end] = res;
  console.log(end, JSON.stringify(res));
}
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/t4-claims.json"), JSON.stringify(out, null, 2) + "\n");
