// The local stack's key set, made new at each start (neon-move-plan.md §8b.7:
// "Local, CI: made new each time the stack starts, in a git-ignored file;
// nothing is committed, the test default included").
//
//   node packages/db/stack/make-keys.mts [file]     (default: stack/.env)
//
// Makes two P-256 pairs, A and B (a set of two, as T9 ran it: PostgREST
// matches several keys by kid), and writes, single-quoted:
//   MW_STACK_JWKS               {"keys":[A,B]}, the public set, which
//                               compose.yaml hands PostgREST
//                               (PGRST_JWT_SECRET; Compose reads stack/.env
//                               for it, being the project folder's .env)
//   MW_STACK_JWT_PRIVATE_KEY    A's private JWK: testing/stack.mts signs with it
//   MW_STACK_JWT_PRIVATE_KEY_B  B's: the tests that both keys are accepted
// The file is git-ignored (.env*). It prints the kids only. These keys are
// for a throwaway local or CI stack and nothing else; they are never the
// key of staging or live, and never the sites' MW_JWT_PRIVATE_KEY.
// `npm run stack:up -w @mango/db` runs this, then starts the stack.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { newKeyPair } from "../src/signer/keys.ts";

export const DEFAULT_KEYS_FILE = join(import.meta.dirname, ".env");

const [arg, ...rest] = process.argv.slice(2);
if (rest.length) {
  console.error("usage: node packages/db/stack/make-keys.mts [file]");
  process.exit(2);
}
const file = arg ? resolve(arg) : DEFAULT_KEYS_FILE;

// A kid of its own each start: local-<UTC time>-a / -b.
const stamp = new Date()
  .toISOString()
  .replace(/[-:]/g, "")
  .replace(/\.\d+Z$/, "z")
  .toLowerCase();
const a = newKeyPair(`local-${stamp}-a`);
const b = newKeyPair(`local-${stamp}-b`);

const quoted = (value: string) => {
  // JSON never holds a single quote here (base64url and fixed names), which
  // keeps the single-quoted dotenv value literal.
  if (value.includes("'")) throw new Error("unexpected quote in a key");
  return `'${value}'`;
};

writeFileSync(
  file,
  [
    "# The local stack's throwaway key set, made by packages/db/stack/make-keys.mts",
    "# at each start. Git-ignored. Never staging's or live's key.",
    `MW_STACK_JWKS=${quoted(JSON.stringify({ keys: [a.publicJwk, b.publicJwk] }))}`,
    `MW_STACK_JWT_PRIVATE_KEY=${quoted(a.privateText)}`,
    `MW_STACK_JWT_PRIVATE_KEY_B=${quoted(b.privateText)}`,
    "",
  ].join("\n"),
  { mode: 0o600 },
);
console.log(`stack keys: made ${a.publicJwk.kid} and ${b.publicJwk.kid}`);
