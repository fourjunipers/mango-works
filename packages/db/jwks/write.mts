// The build step that writes a site's public key set (neon-move-plan.md
// §8b.7; decided by Mark, 11 Dec 2026). Both apps run it before `next build`
// (their `prebuild`, through write-cli.mts), so the key set is a static file
// in public/ that no function serves:
//
//   public/.well-known/jwks/<version>.json            MW_JWKS's current set
//   public/.well-known/jwks/<previous.version>.json   MW_JWKS.previous's set,
//                                                      while a rotation moves
//                                                      the set to a new address
//
// The folder is emptied first, so it holds exactly what this build writes.
// A refusal (`ok: false`) refuses the build:
// - MW_JWKS set but not a key set (any reason in src/signer/keys.ts);
// - MW_JWT_PRIVATE_KEY set but not a valid key, or its public half not in a
//   file this build serves under the same kid (current or previous).
// - MW_JWKS absent with the Neon switch on (NEXT_PUBLIC_MW_SIGN_IN
//   better-auth, read through src/auth/switch.ts), or the switch holding
//   any other value but the off ones (§8b.9 row 4.7).
// MW_JWKS absent entirely, with no private key and the switch off (unset,
// empty or "supabase"): the build passes, writes no key file and logs one
// warning line (Mark, 11 Dec 2026). The switch is read from the build's own
// environment (Netlify's variables), not from an app's .env files.
//
// The variables are read through the signer's keys module, the one place
// allowed to read them (ESLint `mango/signer-only`). Nothing logged or given
// as a reason holds a variable's text or any key material: only versions,
// kids (already checked against the kid pattern) and fixed words.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  jwksFileText,
  readKeySet,
  readSigningKey,
  sameKey,
  type KeySet,
} from "../src/signer/keys.ts";
import { signInProvider } from "../src/auth/switch.ts";

export const JWKS_FOLDER = [".well-known", "jwks"] as const;

export type WriteResult =
  { ok: true; files: string[] } | { ok: false; reason: string };

export function writeJwks({
  env,
  publicDir,
  log,
}: {
  env: Record<string, string | undefined>;
  publicDir: string;
  log: (line: string) => void;
}): WriteResult {
  const folder = join(publicDir, ...JWKS_FOLDER);
  // Only this build's files are ever served: nothing a former build left.
  rmSync(folder, { recursive: true, force: true });

  let switchOn: boolean;
  try {
    switchOn = signInProvider(env.NEXT_PUBLIC_MW_SIGN_IN) === "better-auth";
  } catch {
    return {
      ok: false,
      reason:
        'NEXT_PUBLIC_MW_SIGN_IN must be unset, "supabase" or "better-auth": the build is refused',
    };
  }

  const set = readKeySet(env);
  const key = readSigningKey(env);

  if (key.state === "invalid")
    return {
      ok: false,
      reason:
        "MW_JWT_PRIVATE_KEY is set but is not a valid P-256 private JWK with a kid",
    };

  if (set.state === "absent") {
    if (key.state === "ok")
      return {
        ok: false,
        reason: `MW_JWT_PRIVATE_KEY is set (kid ${key.key.kid}) but MW_JWKS is not, so its public half is in no served file`,
      };
    if (switchOn)
      return {
        ok: false,
        reason:
          "MW_JWKS is not set while NEXT_PUBLIC_MW_SIGN_IN is better-auth (the Neon switch is on), so the Data API would have no key file to read: the build is refused",
      };
    log(
      "jwks: warning: MW_JWKS is not set, so no public key file is written (allowed only while the Neon switch is off)",
    );
    return { ok: true, files: [] };
  }

  if (set.state === "invalid")
    return { ok: false, reason: `${set.reason}: the build is refused` };

  const sets: KeySet[] = [
    set.value,
    ...(set.value.previous ? [set.value.previous] : []),
  ];

  if (key.state === "ok") {
    const served = sets.some((s) =>
      s.keys.some((k) => sameKey(k, key.key.publicJwk)),
    );
    if (!served)
      return {
        ok: false,
        reason: `MW_JWT_PRIVATE_KEY's public half (kid ${key.key.kid}) is in neither ${sets.map((s) => `${s.version}.json`).join(" nor ")} under the same kid: the build is refused`,
      };
  }

  mkdirSync(folder, { recursive: true });
  const files: string[] = [];
  for (const s of sets) {
    const name = `${s.version}.json`;
    writeFileSync(join(folder, name), jwksFileText(s));
    files.push(name);
  }
  const signing =
    key.state === "ok"
      ? `; this build signs with ${key.key.kid}`
      : "; no private key in this build";
  log(
    `jwks: wrote ${sets.map((s) => `/.well-known/jwks/${s.version}.json (${s.keys.length} key${s.keys.length === 1 ? "" : "s"}: ${s.keys.map((k) => k.kid).join(", ")})`).join(" and ")}${signing}`,
  );
  return { ok: true, files };
}
