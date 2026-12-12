// Item (1): every 400 with no code. Each cause x GET, HEAD, POST, PATCH,
// DELETE on the counter table, and an RPC by POST (trial_bump, writes) and
// by GET (trial_peek, reads). Writes results/t1.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Counter, KID, call, strangerKey, token } from "./api.mts";
import { q } from "./db.mts";

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const good = () => token("authenticated");
let rid = 1000;
type M = "GET" | "HEAD" | "POST" | "PATCH" | "DELETE" | "RPC_POST" | "RPC_GET";
const METHODS: M[] = ["GET", "HEAD", "POST", "PATCH", "DELETE", "RPC_POST", "RPC_GET"];

type Case = {
  name: string; group: string;
  auth?: () => { token?: string | null; rawAuth?: string };
  headers?: (m: M) => Record<string, string>;
  table?: string; fn?: { post?: string; get?: string };
  query?: (m: M) => string; body?: (m: M) => string | undefined;
  only?: M[];
};
const isWrite = (m: M) => m === "POST" || m === "PATCH" || m === "DELETE" || m === "RPC_POST";
const isRead = (m: M) => !isWrite(m);
function req(c: Case, m: M) {
  const table = c.table ?? "trial_counter";
  const defQuery: Record<M, string> = { GET: "?select=id,n&id=eq.1", HEAD: "?select=id,n&id=eq.1", POST: "", PATCH: "?id=eq.1", DELETE: "?id=eq.999", RPC_POST: "", RPC_GET: "" };
  const defBody: Record<M, string | undefined> = { GET: undefined, HEAD: undefined, POST: JSON.stringify({ id: rid++, n: 0 }), PATCH: JSON.stringify({ n: 0 }), DELETE: undefined, RPC_POST: JSON.stringify({ by_n: 0 }), RPC_GET: undefined };
  const path = m === "RPC_POST" ? `/rpc/${c.fn?.post ?? "trial_bump"}` : m === "RPC_GET" ? `/rpc/${c.fn?.get ?? "trial_peek"}` : `/${table}`;
  const query = c.query ? c.query(m) : defQuery[m];
  const body = c.body ? c.body(m) : defBody[m];
  const method = m === "RPC_POST" ? "POST" : m === "RPC_GET" ? "GET" : m;
  return { method, path: path + query, body, headers: c.headers?.(m) ?? {} };
}

const profile = (schema: string) => (m: M) => (isRead(m) ? { "accept-profile": schema } : { "content-profile": schema });
const cases: Case[] = [
  { name: "control: a good token", group: "control" },
  // tokens
  { name: "no token", group: "token", auth: () => ({ token: null }) },
  { name: "unknown kid (a key Neon does not hold)", group: "token", auth: () => ({ token: token("authenticated", { key: strangerKey(), kid: `trials5-unknown-${Date.now()}` }) }) },
  { name: "malformed: two parts", group: "token", auth: () => ({ rawAuth: `Bearer ${good().split(".").slice(0, 2).join(".")}` }) },
  { name: "malformed: four parts", group: "token", auth: () => ({ rawAuth: `Bearer ${good()}.AAAA` }) },
  { name: "malformed: header not base64url", group: "token", auth: () => { const [, p, s] = good().split("."); return { rawAuth: `Bearer !!!.${p}.${s}` }; } },
  { name: "malformed: header not JSON", group: "token", auth: () => { const [, p, s] = good().split("."); return { rawAuth: `Bearer ${b64("not json")}.${p}.${s}` }; } },
  { name: "malformed: payload not JSON (signed)", group: "token", auth: () => { const t = good(); const [h] = t.split("."); return { rawAuth: `Bearer ${h}.${b64("not json")}.${t.split(".")[2]}` }; } },
  { name: "malformed: signature not base64url", group: "token", auth: () => { const [h, p] = good().split("."); return { rawAuth: `Bearer ${h}.${p}.!!!` }; } },
  { name: "malformed: not a JWT at all", group: "token", auth: () => ({ rawAuth: "Bearer abc" }) },
  { name: "malformed: empty bearer", group: "token", auth: () => ({ rawAuth: "Bearer " }) },
  { name: "malformed: no Bearer prefix", group: "token", auth: () => ({ rawAuth: good() }) },
  { name: "signature does not match (payload changed)", group: "token", auth: () => { const [h, , s] = good().split("."); return { rawAuth: `Bearer ${h}.${b64(JSON.stringify({ role: "service_role", exp: Math.floor(Date.now() / 1000) + 60 }))}.${s}` }; } },
  { name: "expired 5 minutes ago", group: "token", auth: () => ({ token: token("authenticated", { at: Math.floor(Date.now() / 1000) - 360 }) }) },
  { name: "refused role: does not exist", group: "role", auth: () => ({ token: token("trial_no_such_role") }) },
  { name: "refused role: exists, not granted to authenticator (better_auth_login)", group: "role", auth: () => ({ token: token("better_auth_login") }) },
  { name: "refused role: exists, not granted to authenticator (neondb_owner)", group: "role", auth: () => ({ token: token("neondb_owner") }) },
  { name: "no role claim (runs as anonymous, no grants)", group: "role", auth: () => ({ token: token(null) }) },
  // headers
  { name: "Accept: application/xml", group: "header", headers: () => ({ accept: "application/xml" }) },
  { name: "Accept: text/csv", group: "header", headers: () => ({ accept: "text/csv" }) },
  { name: "profile names a schema that does not exist", group: "header", headers: profile("trial_nope") },
  { name: "profile names a schema that exists, not exposed (platform_private)", group: "header", headers: profile("platform_private") },
  { name: "Prefer: handling=strict with an unknown preference", group: "header", headers: () => ({ prefer: "handling=strict, trial-bogus=1" }) },
  { name: "Prefer: return=bogus", group: "header", headers: () => ({ prefer: "return=bogus" }) },
  { name: "Prefer: tx=rollback", group: "header", headers: () => ({ prefer: "tx=rollback" }) },
  { name: "stray apikey: junk", group: "header", headers: () => ({ apikey: "junk" }) },
  { name: "stray apikey: a good token", group: "header", headers: () => ({ apikey: good() }) },
  { name: "Content-Type: text/plain", group: "header", headers: () => ({ "content-type": "text/plain" }) },
  // queries
  { name: "unknown column in a filter", group: "query", query: (m) => (m === "RPC_GET" ? "?nope=eq.1" : m === "POST" || m === "RPC_POST" ? "?nope=eq.1" : "?nope=eq.1") },
  { name: "unknown column in select", group: "query", query: (m) => (m === "RPC_POST" || m === "RPC_GET" ? "?select=nope" : m === "PATCH" ? "?id=eq.1&select=nope" : m === "DELETE" ? "?id=eq.999&select=nope" : "?select=nope") },
  { name: "bad operator", group: "query", query: (m) => (m === "POST" || m === "RPC_POST" ? "?n=zz.1" : "?n=zz.1") },
  { name: "bad select syntax", group: "query", query: (m) => (m === "PATCH" ? "?id=eq.1&select=n,(" : m === "DELETE" ? "?id=eq.999&select=n,(" : "?select=n,(") },
  { name: "unknown table / function", group: "query", table: "trial_nope", fn: { post: "trial_nope", get: "trial_nope" } },
  { name: "RPC by GET of a writing (volatile) function", group: "query", fn: { get: "trial_bump" }, only: ["RPC_GET"], query: () => "?by_n=0" },
  // bodies
  { name: "body not JSON", group: "body", body: (m) => (isWrite(m) && m !== "DELETE" ? "{" : undefined), only: ["POST", "PATCH", "RPC_POST"] },
  { name: "body wrong type", group: "body", body: (m) => (m === "RPC_POST" ? JSON.stringify({ by_n: "abc" }) : m === "POST" ? JSON.stringify({ id: rid++, n: "abc" }) : JSON.stringify({ n: "abc" })), only: ["POST", "PATCH", "RPC_POST"] },
  { name: "body unknown column / argument", group: "body", body: (m) => (m === "RPC_POST" ? JSON.stringify({ nope: 1 }) : JSON.stringify({ nope: 1 })), only: ["POST", "PATCH", "RPC_POST"] },
  { name: "body is an array of mixed keys", group: "body", body: () => JSON.stringify([{ id: rid++, n: 0 }, { id: rid++, label: "x" }]), only: ["POST"] },
];

const counter = new Counter();
await counter.open();
const rows: any[] = [];
for (const c of cases) {
  for (const m of METHODS) {
    if (c.only && !c.only.includes(m)) continue;
    const r = req(c, m);
    const auth = c.auth ? c.auth() : { token: good() };
    const res = await counter.measure(() => call(r.method, r.path, { ...auth, headers: r.headers, body: r.body }));
    const row = { case: c.name, group: c.group, method: m, status: res.r.status, code: res.r.code, message: res.r.message, details: res.r.details, bodyKind: res.r.bodyKind, ran: res.ran, committedWrites: res.committedWrites, reads: res.reads, ms: res.r.ms, headers: res.r.status >= 400 && (m === "HEAD" || res.r.code === null) ? res.r.headers : undefined };
    rows.push(row);
    console.log(`${String(row.status).padEnd(4)}${String(row.code ?? "-").padEnd(9)}ran=${row.ran} w=${row.committedWrites} r=${row.reads} ${m.padEnd(9)}${c.name}${row.code === null && row.status >= 400 ? ` | ${row.message ?? ""}` : ""}`);
  }
}
await counter.close();
await q("delete from public.trial_counter where id >= 1000");
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/t1.json"), JSON.stringify({ at: new Date().toISOString(), kid: KID(), rows }, null, 2) + "\n");
