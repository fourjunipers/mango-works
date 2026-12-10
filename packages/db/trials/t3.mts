// Trial T3 (neon-move-plan.md §8b.10): a few thousand 60-second tokens, each
// signed on the throwaway Netlify function just before its call, no nbf.
//   node packages/db/trials/t3.mts setup     the function's env (key A, the Data API address, a secret)
//   node packages/db/trials/t3.mts run 4000  calls in batches of 100
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { aliasBase, deploySite, rest } from "./neon.mts";
import { env, KEYS_FILE, need, safe } from "./neon-env.mts";

const cmd = process.argv[2];
// A failed command's error text would carry its arguments (a secret value):
// so only the variable's name and yes or no ever come out.
const netlify = (...args: string[]) => {
  try {
    execFileSync("netlify", args, {
      cwd: join(import.meta.dirname, "netlify"),
      env: { ...process.env, NETLIFY_SITE_ID: need("NETLIFY_TRIALS_SITE_ID") },
      shell: process.platform === "win32",
      stdio: ["ignore", "ignore", "ignore"],
    });
    console.log(`${args[0]} ${args[1]}: yes`);
  } catch {
    console.log(`${args[0]} ${args[1]}: no`);
    process.exit(1);
  }
};

if (cmd === "setup") {
  if (!env.TRIALS_FN_SECRET) {
    const s = randomBytes(24).toString("base64url");
    appendFileSync(KEYS_FILE, `TRIALS_FN_SECRET=${s}\n`);
    env.TRIALS_FN_SECRET = s;
  }
  // Values go to the throwaway site only; never printed. On Windows the JSON
  // key goes base64url so the shell does not touch its quotes.
  netlify("env:set", "TRIALS_FN_KEY_B64", Buffer.from(need("TRIALS_KEY_A")).toString("base64url"));
  netlify("env:set", "TRIALS_FN_KID", need("TRIALS_KID_A"));
  netlify("env:set", "TRIALS_REST_URL", await rest());
  netlify("env:set", "TRIALS_FN_SECRET", env.TRIALS_FN_SECRET);
  console.log("function env set: yes");
} else if (cmd === "run") {
  const total = Number(process.argv[3] ?? 4000);
  const base = await aliasBase();
  const calls: any[] = [];
  const invocations: { status: number; region: string | null; n: number }[] = [];
  while (calls.length < total) {
    const r = await fetch(`${base}/t3`, {
      method: "POST",
      headers: { "x-trials-secret": need("TRIALS_FN_SECRET"), "content-type": "application/json" },
      body: JSON.stringify({ n: Math.min(100, total - calls.length) }),
    });
    if (r.status !== 200) {
      invocations.push({ status: r.status, region: null, n: 0 });
      console.log("invocation", r.status, safe(await r.text()).slice(0, 200));
      if (invocations.filter((i) => i.status !== 200).length > 5) break;
      continue;
    }
    const j: any = await r.json();
    invocations.push({ status: 200, region: j.region, n: j.calls.length });
    calls.push(...j.calls);
    process.stdout.write(`${calls.length} `);
  }
  // Clock: the database's time inside the call against the function's
  // midpoint (half the round trip either side).
  const offsets = calls.filter((c) => c.dbMs !== null).map((c) => c.dbMs - (c.before + c.after) / 2).sort((a, b) => a - b);
  const q = (p: number) => Math.round(offsets[Math.min(offsets.length - 1, Math.floor(p * offsets.length))]);
  const byStatus: Record<string, number> = {};
  for (const c of calls) byStatus[`${c.status} ${c.code ?? ""}`.trim()] = (byStatus[`${c.status} ${c.code ?? ""}`.trim()] ?? 0) + 1;
  const rtt = calls.map((c) => c.after - c.before).sort((a, b) => a - b);
  const out = {
    at: new Date().toISOString(),
    calls: calls.length,
    byStatus,
    invocations: invocations.length,
    regions: [...new Set(invocations.map((i) => i.region))],
    dbMinusNetlifyClockMs: { min: q(0), p50: q(0.5), max: q(0.999999) },
    roundTripMs: { p50: rtt[Math.floor(rtt.length / 2)], p95: rtt[Math.floor(rtt.length * 0.95)], max: rtt.at(-1) },
    first: calls[0]?.before ? new Date(calls[0].before).toISOString() : null,
    last: calls.at(-1)?.after ? new Date(calls.at(-1).after).toISOString() : null,
    failures: calls.filter((c) => c.status !== 200).slice(0, 20),
  };
  mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
  writeFileSync(join(import.meta.dirname, "results/t3.json"), JSON.stringify(out, null, 2) + "\n");
  console.log("\n" + JSON.stringify(out, null, 1));
  console.log(out.calls >= total && byStatus["200"] === out.calls ? "T3: YES" : "T3: NO");
} else if (cmd === "deploy") {
  deploySite({ kind: "keys", keys: ["A", "B"] });
  console.log("deployed");
} else throw new Error("setup | run N | deploy");
