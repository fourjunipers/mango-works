// The Neon and Netlify trials' values. Never prints a value: each is read
// inside try and only "yes" or "no" comes out.
//  - .env.neon-trials.local       Mark's (Neon project, API key, owner URL, Netlify site id)
//  - .env.neon-trials.keys.local  ours (the trial signing keys; make-keys.mts)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readPrivateJwk } from "./jwt.mts";

export const ROOT = join(import.meta.dirname, "../../..");
const MARK_FILE = join(ROOT, ".env.neon-trials.local");
export const KEYS_FILE = join(ROOT, ".env.neon-trials.keys.local");

function parse(file: string): Record<string, string> {
  try {
    if (!existsSync(file)) return {};
    const out: Record<string, string> = {};
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (!m) continue;
      let v = m[2].trim();
      if (/^(".*"|'.*')$/.test(v)) v = v.slice(1, -1);
      out[m[1]] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export const env = { ...parse(MARK_FILE), ...parse(KEYS_FILE) };

export const MARK_VARS = [
  "NEON_TRIALS_PROJECT_ID",
  "NEON_TRIALS_API_KEY",
  "NEON_TRIALS_OWNER_URL",
  "NETLIFY_TRIALS_SITE_ID",
] as const;

export function need(name: string): string {
  const v = env[name];
  if (!v) throw new Error(`${name} is empty`);
  return v;
}

/** The owner URL for another database on the same endpoint. */
export function ownerUrl(database: string): string {
  const u = new URL(need("NEON_TRIALS_OWNER_URL"));
  u.pathname = `/${database}`;
  return u.toString();
}

export const APP_DB = "mango_trials";

/** Scrubs anything that looks like a secret from text before it is shown. */
export function safe(text: unknown): string {
  return String(text)
    .replace(/postgres(ql)?:\/\/[^\s"']+/g, "postgresql://<hidden>")
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g, "<jwt>")
    .replace(/npg_[A-Za-z0-9]+/g, "<hidden>")
    .replace(/napi_[A-Za-z0-9]+/g, "<hidden>")
    .replace(/"d"\s*:\s*"[^"]+"/g, '"d":"<hidden>"');
}

export function key(name: "A" | "B" | "C") {
  return { kid: env[`TRIALS_KID_${name}`], jwk: readPrivateJwk(env[`TRIALS_KEY_${name}`]) };
}

if (import.meta.main) {
  for (const v of MARK_VARS) {
    let ok = false;
    try {
      ok = !!env[v] && (v !== "NEON_TRIALS_OWNER_URL" || new URL(env[v]).protocol.startsWith("postgres"));
    } catch {
      ok = false;
    }
    console.log(`${v}: ${ok ? "yes" : "no"}`);
  }
  for (const k of ["A", "B", "C"] as const) console.log(`trial key ${k}: ${key(k).jwk && key(k).kid ? "yes" : "no"}`);
}
