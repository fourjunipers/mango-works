// Item (4): a direct pooled connection through pg (the -pooler address, as
// the owner). Writes results/t4.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownerClient } from "./db.mts";
import { safe } from "./env.mts";

const out: Record<string, unknown> = { at: new Date().toISOString() };
const log = (k: string, v: unknown) => { out[k] = v; console.log(k, typeof v === "string" ? v : JSON.stringify(v)); };
const pooled = async () => { const c = ownerClient({ pooled: true }); await c.connect(); return c; };
const one = async (c: any, sql: string) => (await c.query(sql)).rows[0];
const STATE = `select current_user as role, pg_backend_pid() as pid,
  coalesce(nullif(current_setting('request.jwt.claims', true), ''), '(empty)') as claims,
  coalesce(platform_private.app_role(), '(null)') as app_role`;

log("pooler mode check", await (async () => { const c = await pooled(); const r = await one(c, "select current_setting('server_version') v, inet_server_port() port"); await c.end(); return r; })());

for (const end of ["commit", "rollback"] as const) {
  const c = await pooled();
  const runs: any[] = [];
  for (let i = 0; i < 25; i++) {
    await c.query("begin");
    try { await c.query("set local role service_role"); }
    catch (e: any) { await c.query("rollback"); runs.push({ refused: `${e.code} ${safe(e.message)}` }); continue; }
    const inside = await one(c, STATE);
    await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    const withClaims = await one(c, STATE);
    await c.query(end);
    const after = await one(c, STATE);
    runs.push({ inside, withClaims, after, samePid: after.pid === inside.pid });
  }
  await c.end();
  const refusedRuns = runs.filter((r) => r.refused);
  log(`${end}: set local role service_role refused`, `${refusedRuns.length} of ${runs.length}${refusedRuns.length ? " (" + refusedRuns[0].refused + ")" : ""}`);
  if (refusedRuns.length) { await c.end(); continue; }
  const same = runs.filter((r) => r.samePid);
  log(`${end}: runs`, runs.length);
  log(`${end}: inside the transaction, role`, [...new Set(runs.map((r) => r.inside.role))]);
  log(`${end}: inside, app_role() before set_config`, [...new Set(runs.map((r) => r.inside.app_role))]);
  log(`${end}: inside, app_role() after set_config(..., true)`, [...new Set(runs.map((r) => r.withClaims.app_role))]);
  log(`${end}: after, on the same backend (pid equal)`, `${same.length} of ${runs.length}`);
  log(`${end}: after, same backend: role / claims / app_role`, [...new Set(same.map((r) => `${r.after.role} / ${r.after.claims} / ${r.after.app_role}`))]);
  log(`${end}: after, any backend: role / claims / app_role`, [...new Set(runs.map((r) => `${r.after.role} / ${r.after.claims} / ${r.after.app_role}`))]);
}

{
  const c = await pooled();
  let refused = "no";
  try { await c.query("begin"); await c.query("set local role authenticated"); const r = await one(c, "select current_user u, pg_backend_pid() pid"); await c.query("commit"); const after = await one(c, "select current_user u, pg_backend_pid() pid"); refused = `no: it ran as ${r.u}; after commit ${after.u}${after.pid === r.pid ? " on the same backend" : " (another backend)"}`; }
  catch (e: any) { refused = `yes: ${e.code} ${safe(e.message)}`; }
  await c.query("rollback").catch(() => {});
  log("set local role authenticated refused", refused);
  let refusedAnon = "no";
  try { await c.query("begin"); await c.query("set local role anonymous"); refusedAnon = `no: it ran as ${(await one(c, "select current_user u")).u}`; }
  catch (e: any) { refusedAnon = `yes: ${e.code}`; }
  await c.query("rollback").catch(() => {});
  log("set local role anonymous refused (Neon's)", refusedAnon);
  await c.end();
}

// A session set on one pooled client, seen by another.
{
  const a = await pooled();
  const setOn = await one(a, "select pg_backend_pid() pid");
  await a.query("set statement_timeout = '4321ms'");
  await a.query("select set_config('trial.leak', 'from-client-a', false)");
  const aSees = await one(a, "select pg_backend_pid() pid, current_setting('statement_timeout') st, current_setting('trial.leak', true) leak");
  const seen: any[] = [];
  for (let i = 0; i < 20; i++) {
    const b = await pooled();
    seen.push(await one(b, "select pg_backend_pid() pid, current_setting('statement_timeout') st, coalesce(current_setting('trial.leak', true), '') leak"));
    await b.end();
  }
  const onA = seen.filter((s) => s.pid === setOn.pid);
  log("session set: client A's backend", { setOnSamePidAsRead: aSees.pid === setOn.pid, aSees: { st: aSees.st, leak: aSees.leak } });
  log("session set: other clients reaching A's backend", `${onA.length} of ${seen.length}`);
  log("session set: what those saw", [...new Set(onA.map((s) => `${s.st} / ${s.leak}`))]);
  log("session set: other clients on other backends saw", [...new Set(seen.filter((s) => s.pid !== setOn.pid).map((s) => `${s.st} / ${s.leak}`))]);
  await a.end();
  // Clean up: reset on whatever backends still carry it.
  let cleaned = 0;
  for (let i = 0; i < 30; i++) {
    const c = await pooled();
    const r = await one(c, "select current_setting('trial.leak', true) leak, current_setting('statement_timeout') st");
    if ((r.leak ?? "") !== "" || r.st === "4321ms") { await c.query("reset statement_timeout"); await c.query("select set_config('trial.leak', '', false)"); cleaned++; }
    await c.end();
  }
  log("session set: backends reset afterwards", cleaned);
}
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/t4.json"), JSON.stringify(out, null, 2) + "\n");
