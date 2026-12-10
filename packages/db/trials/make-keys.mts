// Makes the trials' three signing keys (A, B, C) into a git-ignored file at
// the worktree root, once. Prints only their kids. Never Mark's file.
import { existsSync, writeFileSync } from "node:fs";
import { newKeyPair } from "./jwt.mts";
import { KEYS_FILE } from "./neon-env.mts";

if (existsSync(KEYS_FILE)) {
  console.log("keys file exists: left as it is");
} else {
  const lines: string[] = [];
  for (const n of ["A", "B", "C"]) {
    const k = newKeyPair(`trials-2026-12-${n.toLowerCase()}`);
    lines.push(`TRIALS_KID_${n}=${k.kid}`, `TRIALS_KEY_${n}=${JSON.stringify(k.privateJwk)}`);
  }
  writeFileSync(KEYS_FILE, lines.join("\n") + "\n", { mode: 0o600 });
  console.log("made keys: trials-2026-12-a, -b, -c");
}
