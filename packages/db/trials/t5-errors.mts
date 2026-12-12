// Item (5): our raised reasons (P0001, 22023) and our constraint names reach
// the caller unchanged, through the Data API (raw and supabase-js), compared
// with what Postgres says to the owner directly. Writes results/t5.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { REST, call, token } from "./api.mts";
import { ownerClient } from "./db.mts";
import { safe } from "./env.mts";

type Case = { name: string; role: string; schema?: string; method: string; path: string; body: unknown; direct: string; sb: (c: any) => any; expect: { code: string; text: string } };
const uuid0 = "00000000-0000-0000-0000-000000000000";
const cases: Case[] = [
  { name: "raise exception 'hold_expired' (P0001 by default)", role: "authenticated", method: "POST", path: "/rpc/trial_raise", body: { kind: "plain" }, direct: "select public.trial_raise('plain')", sb: (c) => c.rpc("trial_raise", { kind: "plain" }), expect: { code: "P0001", text: "hold_expired" } },
  { name: "raise 'try_again' using errcode P0001, detail, hint", role: "authenticated", method: "POST", path: "/rpc/trial_raise", body: { kind: "p0001" }, direct: "select public.trial_raise('p0001')", sb: (c) => c.rpc("trial_raise", { kind: "p0001" }), expect: { code: "P0001", text: "try_again" } },
  { name: "raise 'invalid_request' using errcode 22023", role: "authenticated", method: "POST", path: "/rpc/trial_raise", body: { kind: "22023" }, direct: "select public.trial_raise('22023')", sb: (c) => c.rpc("trial_raise", { kind: "22023" }), expect: { code: "22023", text: "invalid_request" } },
  { name: "check constraint trial_counter_n_nonneg (inside a function)", role: "authenticated", method: "POST", path: "/rpc/trial_raise", body: { kind: "check" }, direct: "select public.trial_raise('check')", sb: (c) => c.rpc("trial_raise", { kind: "check" }), expect: { code: "23514", text: "trial_counter_n_nonneg" } },
  { name: "unique constraint trial_counter_label_key (inside a function)", role: "authenticated", method: "POST", path: "/rpc/trial_raise", body: { kind: "unique" }, direct: "select public.trial_raise('unique')", sb: (c) => c.rpc("trial_raise", { kind: "unique" }), expect: { code: "23505", text: "trial_counter_label_key" } },
  { name: "check constraint trial_counter_n_nonneg (PATCH)", role: "authenticated", method: "PATCH", path: "/trial_counter?id=eq.1", body: { n: -1 }, direct: "update public.trial_counter set n = -1 where id = 1", sb: (c) => c.from("trial_counter").update({ n: -1 }).eq("id", 1), expect: { code: "23514", text: "trial_counter_n_nonneg" } },
  { name: "unique constraint trial_counter_label_key (POST)", role: "authenticated", method: "POST", path: "/trial_counter", body: { id: 98, label: "one" }, direct: "insert into public.trial_counter (id, label) values (98, 'one')", sb: (c) => c.from("trial_counter").insert({ id: 98, label: "one" }), expect: { code: "23505", text: "trial_counter_label_key" } },
  { name: "real: platform.add_to_order(null, null, null) as service_role", role: "service_role", schema: "platform", method: "POST", path: "/rpc/add_to_order", body: { p_tenant_id: uuid0, p_order_id: null, p_request: null }, direct: `select platform.add_to_order('${uuid0}', null, null)`, sb: (c) => c.schema("platform").rpc("add_to_order", { p_tenant_id: uuid0, p_order_id: null, p_request: null }), expect: { code: "22023", text: "invalid_request" } },
  { name: "real: platform.tenants currency 'thb' as service_role", role: "service_role", schema: "platform", method: "POST", path: "/tenants", body: { name: "t", slug: "trial-5-0", country: "TH", currency: "thb", locale: "th-TH" }, direct: `insert into platform.tenants (name, slug, country, currency, locale) values ('t', 'trial-5-0', 'TH', 'thb', 'th-TH')`, sb: (c) => c.schema("platform").from("tenants").insert({ name: "t", slug: "trial-5-0", country: "TH", currency: "thb", locale: "th-TH" }), expect: { code: "23514", text: "tenants_currency_check" } },
];
const owner = ownerClient();
await owner.connect();
const rows: any[] = [];
for (const c of cases) {
  let d: any = {};
  try { await owner.query("begin"); await owner.query(c.direct); d = { code: "none" }; } catch (e: any) { d = { code: e.code, message: e.message, detail: e.detail ?? null, hint: e.hint ?? null, constraint: e.constraint ?? null }; }
  await owner.query("rollback");
  const prof = c.schema ? { "content-profile": c.schema } : {};
  const api = await call(c.method, c.path, { token: token(c.role), headers: prof, body: JSON.stringify(c.body) });
  const sbc = createClient(REST().replace(/\/rest\/v1$/, ""), token(c.role), { auth: { persistSession: false, autoRefreshToken: false }, db: { retry: false } });
  const sb = await c.sb(sbc);
  const sbe = sb.error ? { code: sb.error.code, message: sb.error.message, details: sb.error.details, hint: sb.error.hint } : null;
  const same = (x: any, y: any) => (x ?? null) === (y ?? null);
  const row = {
    case: c.name, expect: c.expect,
    direct: { code: d.code, message: safe(d.message), detail: d.detail && safe(d.detail), hint: d.hint },
    api: { status: api.status, code: api.code, message: api.message, details: api.details, hint: api.hint },
    supabaseJs: sbe && { ...sbe, message: safe(sbe.message), details: sbe.details && safe(sbe.details) },
    codeUnchanged: api.code === d.code && sbe?.code === d.code && d.code === c.expect.code,
    messageUnchanged: api.message === safe(d.message) && sbe?.message === d.message,
    detailUnchanged: same(api.details, d.detail && safe(d.detail)) && same(sbe?.details, d.detail),
    hintUnchanged: same(api.hint, d.hint) && same(sbe?.hint, d.hint),
    reasonOrConstraintNamed: (api.message ?? "").includes(c.expect.text),
  };
  rows.push(row);
  console.log(`${row.api.status} ${String(row.api.code).padEnd(6)} code=${row.codeUnchanged ? "same" : "DIFF"} message=${row.messageUnchanged ? "same" : "DIFF"} detail=${row.detailUnchanged ? "same" : "DIFF"} hint=${row.hintUnchanged ? "same" : "DIFF"} named=${row.reasonOrConstraintNamed ? "yes" : "NO"} | ${c.name} | "${row.api.message}"`);
}
await owner.end();
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/t5.json"), JSON.stringify({ at: new Date().toISOString(), rows }, null, 2) + "\n");
