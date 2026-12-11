// Makes a new signing key pair and prints it to the screen. Writes nothing:
// no file, no clipboard, no network (neon-move-plan.md §8b.7, K8).
//
//   node packages/db/jwks/new-key-pair.mts <kid>
//
// The kid names the environment and the month it was made, e.g.
// live-2026-12 or staging-2026-12 (lower-case letters, digits, . _ -).
// It prints two lines of JSON:
// - the private key, for MW_JWT_PRIVATE_KEY on both sites (and, for live,
//   Mark's password manager; nowhere else);
// - the public key, to add to MW_JWKS's "keys" on both sites.
// Run it in a terminal of your own. For live, only Mark runs it, and no AI
// session ever sees its output.
import { KID_PATTERN, newKeyPair } from "../src/signer/keys.ts";

const args = process.argv.slice(2);
if (args.length !== 1 || !KID_PATTERN.test(args[0])) {
  console.error(
    `usage: node packages/db/jwks/new-key-pair.mts <kid>   (the kid matches ${KID_PATTERN})`,
  );
  process.exit(2);
}

const { privateText, publicJwk } = newKeyPair(args[0]);
console.log(
  "Private key, for MW_JWT_PRIVATE_KEY (never in a file, a chat or the repo):",
);
console.log(privateText);
console.log("Public key, to add to MW_JWKS's keys:");
console.log(JSON.stringify(publicJwk));
