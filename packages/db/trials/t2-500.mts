// Point 1 of Mark's 11 Dec message: which calls answer 500? 300 tokens with a
// kid Neon does not hold (key C, not served) and 300 with a held kid (A, B),
// interleaved, every status kept. Writes results/t2-500.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tok, whoami } from "./neon.mts";
import { safe } from "./neon-env.mts";
const tally: Record<string, Record<string, number>> = { unknownKid: {}, knownKidA: {}, knownKidB: {} };
const samples: Record<string, string> = {};
for (let i = 0; i < 300; i++) {
  for (const [name, k] of [["unknownKid", "C"], [i % 2 ? "knownKidA" : "knownKidB", i % 2 ? "A" : "B"]] as const) {
    const r = await whoami(tok(k, "anon"));
    const key = `${r.status}${r.code && r.code !== "null" ? " " + r.code : ""}`;
    tally[name][key] = (tally[name][key] ?? 0) + 1;
    if (r.status >= 500) samples[`${name} ${r.status}`] = safe(r.body?.message ?? r.body).slice(0, 80);
  }
}
const out = { at: new Date().toISOString(), tally, samples500: samples };
console.log(JSON.stringify(out, null, 1));
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/t2-500.json"), JSON.stringify(out, null, 2) + "\n");
