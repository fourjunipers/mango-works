// Item (2): supabase-js at the version packages/db pins, against Neon's
// Data API, created with db: { retry: false }. Writes results/t2.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { atMostOne, exactlyOne } from "../src/rows.ts";
import { REST, strangerKey, token } from "./api.mts";
import { safe } from "./env.mts";

const out: Record<string, unknown> = { at: new Date().toISOString() };
const log = (k: string, v: unknown) => { out[k] = v; console.log(k, JSON.stringify(v)); };
log("supabase-js", (await import("@supabase/supabase-js/package.json", { with: { type: "json" } })).default.version);
log("postgrest-js", (await import("@supabase/postgrest-js/package.json", { with: { type: "json" } })).default.version);

const sent: any[] = [];
function client(tok: string, retry: boolean | undefined = false) {
  const spy: typeof fetch = async (input, init) => {
    const h = new Headers(init?.headers);
    const names: Record<string, string> = {};
    h.forEach((v, k) => {
      names[k] = k === "apikey" || k === "authorization" ? (v.includes(tok) ? (k === "authorization" ? "Bearer <the key given to createClient>" : "<the key given to createClient>") : "<other>") : safe(v);
    });
    const u = new URL(String(input instanceof Request ? input.url : input));
    sent.push({ method: init?.method ?? "GET", path: u.pathname.replace(/^.*\/rest\/v1/, ""), query: u.search, headers: names });
    return fetch(input, init);
  };
  return createClient(REST().replace(/\/rest\/v1$/, ""), tok, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    db: retry === undefined ? {} : { retry },
    global: { fetch: spy },
  });
}
const pick = (r: any) => ({ status: r.status, data: r.data, count: r.count ?? undefined, error: r.error ? { code: r.error.code, message: safe(r.error.message).slice(0, 160), details: r.error.details ? safe(r.error.details).slice(0, 160) : r.error.details, hint: r.error.hint ?? null } : null });

const auth = client(token("authenticated"));
const svc = client(token("service_role"));


log("from().select()", pick(await auth.from("trial_counter").select("id,n").eq("id", 1)));
log("from().update()", pick(await auth.from("trial_counter").update({ n: 0 }).eq("id", 1).select("id,n")));
log("rpc() POST (trial_bump)", pick(await auth.rpc("trial_bump", { by_n: 0 })));
log("rpc() GET (trial_peek, get: true)", pick(await auth.rpc("trial_peek", {}, { get: true })));
log("schema('platform').rpc() as authenticated", pick(await auth.schema("platform").rpc("trial_settings")));
log("schema('platform').from('tenants') as service_role", pick(await svc.schema("platform").from("tenants").select("id").limit(1)));
log("schema('platform_private') (not exposed)", pick(await svc.schema("platform_private").rpc("app_role")));
log("head: true count (trial_rows)", pick(await auth.from("trial_rows").select("*", { count: "exact", head: true })));

for (const [label, grp] of [["0 rows", "none"], ["1 row", "single"], ["3 rows", "many"]] as const) {
  log(`exactlyOne, ${label}`, pick(await exactlyOne(auth.from("trial_rows").select("id").eq("grp", grp))));
  log(`atMostOne, ${label}`, pick(await atMostOne(auth.from("trial_rows").select("id").eq("grp", grp))));
}

// Errors as supabase-js shows them.
const stranger = client(token("authenticated", { key: strangerKey(), kid: `trials5-unknown-${Date.now()}` }));
log("unknown kid: select", pick(await stranger.from("trial_counter").select("id").eq("id", 1)));
log("unknown kid: head count", pick(await stranger.from("trial_counter").select("*", { count: "exact", head: true })));
log("unknown kid: rpc", pick(await stranger.rpc("trial_bump", { by_n: 0 })));
const expired = client(token("authenticated", { at: Math.floor(Date.now() / 1000) - 360 }));
log("expired: select", pick(await expired.from("trial_counter").select("id").eq("id", 1)));
log("expired: head count", pick(await expired.from("trial_counter").select("*", { count: "exact", head: true })));
log("bad column: head count", pick(await auth.from("trial_counter").select("nope", { count: "exact", head: true })));

const retryHeaders = sent.filter((s) => "x-retry-count" in s.headers).length;
log("requests sent", sent.length);
log("requests carrying X-Retry-Count", retryHeaders);
log("headers of the first request", sent[0]);
log("distinct header names", [...new Set(sent.flatMap((s) => Object.keys(s.headers)))].sort());
log("x-client-info values", [...new Set(sent.map((s) => s.headers["x-client-info"]))]);
log("one request per call (no retries)", sent.map((s) => `${s.method} ${s.path}`));
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/t2.json"), JSON.stringify({ ...out, sent }, null, 2) + "\n");
