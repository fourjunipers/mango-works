// The 5.0 trials' values. Never prints a value: each is read inside try and
// only "yes" or "no" comes out.
//  - .env.neon-5-0-trials.local       Mark's (Neon API key, project, branch, addresses)
//  - .env.neon-5-0-trials.keys.local  ours (the trial signing key; write-keys.mts)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "../../..");
const MARK_FILE = join(ROOT, ".env.neon-5-0-trials.local");
const KEYS_FILE = join(ROOT, ".env.neon-5-0-trials.keys.local");
export const APP_DB = "mango_trials";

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

export function need(name: string): string {
  const v = env[name];
  if (!v) throw new Error(`${name} is empty`);
  return v;
}

/** Hides anything that looks like a secret before text is shown or kept. */
export function safe(text: unknown): string {
  let s = String(text)
    .replace(/postgres(ql)?:\/\/[^\s"']+/g, "postgresql://<hidden>")
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g, "<jwt>")
    .replace(/npg_[A-Za-z0-9]+/g, "<hidden>")
    .replace(/napi_[A-Za-z0-9]+/g, "<hidden>")
    .replace(/"d"\s*:\s*"[^"]+"/g, '"d":"<hidden>"')
    .replace(/ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech/g, "<endpoint>");
  for (const v of Object.values(env)) if (v && v.length >= 8) s = s.split(v).join("<hidden>");
  return s;
}

const checks: Record<string, (v: string) => boolean> = {
  NEON_TRIALS_API_KEY: (v) => v.length >= 20 && !/\s/.test(v),
  NEON_TRIALS_PROJECT_ID: (v) => /^[a-z0-9-]+$/.test(v),
  NEON_TRIALS_BRANCH_ID: (v) => /^br-[a-z0-9-]+$/.test(v),
  NEON_TRIALS_OWNER_URL: (v) => {
    const u = new URL(v);
    return (
      /^postgres(ql)?:$/.test(u.protocol) &&
      /^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(u.hostname) &&
      !u.hostname.split(".")[0].endsWith("-pooler") &&
      u.pathname === `/${APP_DB}` &&
      !!u.username &&
      !!u.password
    );
  },
  NEON_TRIALS_DATA_API_URL: (v) => {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname.endsWith(".neon.tech") && u.pathname.includes(APP_DB);
  },
  NEON_TRIALS_JWKS_URL: (v) => new URL(v).protocol === "https:",
};

if (import.meta.main) {
  console.log(`Mark's file present: ${existsSync(MARK_FILE) ? "yes" : "no"}`);
  for (const [name, check] of Object.entries(checks)) {
    let ok = false;
    try {
      ok = !!env[name] && check(env[name]);
    } catch {
      ok = false;
    }
    console.log(`${name}: ${ok ? "yes" : "no"}`);
  }
  let key = false;
  try {
    key = !!JSON.parse(need("MW_JWT_PRIVATE_KEY")).d && !!env.TRIALS_KID;
  } catch {
    key = false;
  }
  console.log(`trial signing key: ${key ? "yes" : "no"}`);
}
