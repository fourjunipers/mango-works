// Item (3): statement_timeout through the Data API as anon, authenticated,
// service_role and platform_server: read it (3 calls each), then a 9.5 s
// sleep, which an 8 s limit cancels (57014). Writes results/t3.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { call, token } from "./api.mts";
const roles = ["anon", "authenticated", "service_role", "platform_server"] as const;
const out: any[] = [];
for (const role of roles) {
  const schema = role === "platform_server" ? "platform" : "public";
  const prof = schema === "platform" ? { "content-profile": "platform", "accept-profile": "platform" } : {};
  const reads = [];
  for (let i = 0; i < 3; i++) {
    const r = await call("POST", "/rpc/trial_settings", { token: token(role), headers: prof, body: "{}" });
    let v: any = null;
    reads.push({ status: r.status, code: r.code });
    if (r.status === 200) {
      const res = await fetch(`${(await import("./api.mts")).REST()}/rpc/trial_settings`, { method: "POST", headers: { authorization: `Bearer ${token(role)}`, "content-type": "application/json", ...prof }, body: "{}" });
      v = await res.json();
      reads[i] = { ...reads[i], value: v };
    }
  }
  const t = performance.now();
  const s = await call("POST", "/rpc/trial_sleep", { token: token(role), headers: prof, body: JSON.stringify({ seconds: 9.5 }) });
  const row = { role, schema, reads, sleep95: { status: s.status, code: s.code, message: s.message, seconds: Math.round((performance.now() - t) / 100) / 10 } };
  out.push(row);
  console.log(role.padEnd(16), "statement_timeout:", [...new Set(reads.map((r: any) => r.value?.statement_timeout ?? `${r.status} ${r.code}`))].join(","), "current_user:", reads[0].value?.current_user ?? "-", "lock_timeout:", reads[0].value?.lock_timeout ?? "-", "| sleep 9.5s ->", s.status, s.code, `${row.sleep95.seconds}s`);
}
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/t3.json"), JSON.stringify({ at: new Date().toISOString(), out }, null, 2) + "\n");
