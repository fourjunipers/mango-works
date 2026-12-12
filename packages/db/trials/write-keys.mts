// Reads new-key-pair.mts's four lines on stdin and writes, printing only the kid:
//  - .env.neon-5-0-trials.keys.local at the worktree root (git-ignored): the
//    private half (MW_JWT_PRIVATE_KEY) and its kid; never Mark's file;
//  - trials/netlify/public/.well-known/jwks.json: the public half, to serve.
// Refuses to overwrite an existing keys file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../../..");
const KEYS_FILE = join(ROOT, ".env.neon-5-0-trials.keys.local");
const JWKS_FILE = join(import.meta.dirname, "netlify/public/.well-known/jwks.json");

if (existsSync(KEYS_FILE)) {
  console.log("keys file exists: left as it is");
  process.exit(0);
}
let ok = false;
try {
  const lines = readFileSync(0, "utf8").split(/\r?\n/);
  const priv = JSON.parse(lines[1]);
  const pub = JSON.parse(lines[3]);
  if (!priv.d || pub.d || priv.kid !== pub.kid || priv.x !== pub.x) throw new Error();
  writeFileSync(KEYS_FILE, `MW_JWT_PRIVATE_KEY=${lines[1]}\nTRIALS_KID=${priv.kid}\n`, { mode: 0o600 });
  writeFileSync(JWKS_FILE, JSON.stringify({ keys: [pub] }) + "\n");
  ok = true;
  console.log(`kid: ${priv.kid}`);
} catch {
  /* nothing printed from the input */
}
console.log(`keys written: ${ok ? "yes" : "no"}`);
process.exitCode = ok ? 0 : 1;
