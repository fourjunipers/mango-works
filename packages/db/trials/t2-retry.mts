// Item (2), retry off: a fake fetch that answers 503 (and then 520) counts
// how many times supabase-js sends one call, with db.retry false and with no
// db option. No network: the fake answers.
import { createClient } from "@supabase/supabase-js";
async function attempts(db: Record<string, unknown> | undefined, status: number, method: "select" | "rpc" | "head") {
  let n = 0;
  const fake: typeof fetch = async () => { n++; return new Response(JSON.stringify({ message: "fake" }), { status, headers: { "content-type": "application/json", "retry-after": "0" } }); };
  const c = createClient("https://fake.invalid", "fake-key", { auth: { persistSession: false, autoRefreshToken: false }, ...(db ? { db } : {}), global: { fetch: fake } });
  const q = method === "select" ? c.from("t").select("id") : method === "head" ? c.from("t").select("*", { count: "exact", head: true }) : c.rpc("f");
  const flag = (q as any).retryEnabled;
  await q;
  return { flag, attempts: n };
}
for (const status of [503, 520])
  for (const m of ["select", "head", "rpc"] as const) {
    const off = await attempts({ retry: false }, status, m);
    const def = await attempts(undefined, status, m);
    console.log(`${status} ${m.padEnd(6)} retry:false -> ${off.attempts} attempt(s) (flag ${off.flag}); no db option -> ${def.attempts} attempt(s) (flag ${def.flag})`);
  }
