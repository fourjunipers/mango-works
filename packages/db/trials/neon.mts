// Neon's API, the trials' database, the Data API calls and the throwaway
// Netlify site's draft deploys. Nothing here prints a secret.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { jwks, publicOf, sign, claims as mkClaims } from "./jwt.mts";
import { APP_DB, env, key, need, ownerUrl, safe } from "./neon-env.mts";

const BASE = "https://console.neon.tech/api/v2";

export async function neonApi(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/projects/${need("NEON_TRIALS_PROJECT_ID")}${path}`, {
    method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${need("NEON_TRIALS_API_KEY")}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = safe(text).slice(0, 400);
  }
  return { status: res.status, body: parsed };
}

export async function branch() {
  const b = await neonApi("GET", "/branches");
  if (b.status !== 200) throw new Error(`branches: HTTP ${b.status} ${safe(JSON.stringify(b.body)).slice(0, 300)}`);
  const br = b.body.branches.find((x: any) => x.default) ?? b.body.branches[0];
  return br.id as string;
}

export async function sql<R extends pg.QueryResultRow = pg.QueryResultRow>(
  database: string,
  text: string,
  params: unknown[] = [],
): Promise<R[]> {
  const c = new pg.Client({ connectionString: ownerUrl(database) });
  await c.connect();
  try {
    return (await c.query<R>(text, params)).rows;
  } finally {
    await c.end();
  }
}

export const appSql = <R extends pg.QueryResultRow = pg.QueryResultRow>(t: string, p: unknown[] = []) =>
  sql<R>(APP_DB, t, p);

// ---------- the Data API ----------

let restUrl: string | null = null;
export async function rest(): Promise<string> {
  if (restUrl) return restUrl;
  const r = await neonApi("GET", `/branches/${await branch()}/data-api/${APP_DB}`);
  if (r.status !== 200 || !r.body?.url) throw new Error(`data-api: HTTP ${r.status}`);
  restUrl = r.body.url as string;
  return restUrl;
}

export type CallResult = { status: number; code: string | null; body: any; ms: number };

export async function whoami(token: string | null): Promise<CallResult> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const t = performance.now();
  let r: Response;
  try {
    r = await fetch(`${await rest()}/rpc/trial_whoami`, { method: "POST", headers, body: "{}", signal: AbortSignal.timeout(20_000) });
  } catch {
    // A network failure on our side, not an answer from Neon: status 0.
    return { status: 0, code: "network", body: null, ms: Math.round(performance.now() - t) };
  }
  const text = await r.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* text */
  }
  return {
    status: r.status,
    code: body && typeof body === "object" && "code" in body ? String(body.code) : null,
    body,
    ms: Math.round(performance.now() - t),
  };
}

/** A token from trial key A, B or C, with its own kid unless told otherwise. */
export function tok(
  k: "A" | "B" | "C",
  role: string | null = "anon",
  opts: { life?: number; sub?: string; kid?: string | null; extra?: Record<string, unknown>; at?: number } = {},
) {
  const { kid, jwk } = key(k);
  if (!jwk || !kid) throw new Error(`trial key ${k} missing`);
  const header = opts.kid === null ? {} : { kid: opts.kid ?? kid };
  return sign(jwk, header, { ...mkClaims(role, opts.life ?? 60, opts.sub, opts.at), ...(opts.extra ?? {}) });
}

// ---------- the throwaway Netlify site (draft deploys, alias "trials") ----------

export const ALIAS = "trials";
const SITE_DIR = join(import.meta.dirname, "netlify");
const PUBLIC = join(SITE_DIR, "public");

export function publicKeys(...names: ("A" | "B" | "C")[]) {
  return jwks(
    ...names.map((n) => {
      const { kid, jwk } = key(n);
      if (!jwk || !kid) throw new Error(`trial key ${n} missing`);
      return publicOf(jwk, kid);
    }),
  );
}

export type SiteShape =
  | { kind: "keys"; keys: ("A" | "B" | "C")[] }
  | { kind: "missing" } // jwks.json answers 404
  | { kind: "redirect"; keys: ("A" | "B" | "C")[]; status: 301 | 302 } // jwks.json redirects to keys.json
  | { kind: "two"; keys: ("A" | "B" | "C")[]; second: ("A" | "B" | "C")[] } // jwks.json and keys.json, each its own set
  | { kind: "secondOnly"; second: ("A" | "B" | "C")[] }; // jwks.json 404, keys.json up

/** Deploys the site as a draft to the alias; returns the deploy's URL for the alias. */
export function deploySite(shape: SiteShape): string {
  rmSync(PUBLIC, { recursive: true, force: true });
  mkdirSync(join(PUBLIC, ".well-known"), { recursive: true });
  writeFileSync(join(PUBLIC, "index.html"), "<!doctype html><title>trials</title>throwaway\n");
  let redirects = "";
  if (shape.kind === "secondOnly")
    writeFileSync(join(PUBLIC, "keys.json"), JSON.stringify(publicKeys(...shape.second)));
  if (shape.kind === "two") {
    writeFileSync(join(PUBLIC, ".well-known/jwks.json"), JSON.stringify(publicKeys(...shape.keys)));
    writeFileSync(join(PUBLIC, "keys.json"), JSON.stringify(publicKeys(...shape.second)));
  }
  if (shape.kind === "keys")
    writeFileSync(join(PUBLIC, ".well-known/jwks.json"), JSON.stringify(publicKeys(...shape.keys)));
  if (shape.kind === "redirect") {
    writeFileSync(join(PUBLIC, "keys.json"), JSON.stringify(publicKeys(...shape.keys)));
    redirects = `/.well-known/jwks.json /keys.json ${shape.status}!\n`;
  }
  writeFileSync(join(PUBLIC, "_redirects"), redirects);
  const out = execFileSync(
    "netlify",
    [
      "deploy",
      "--alias", ALIAS,
      "--dir", PUBLIC,
      "--functions", join(SITE_DIR, "functions"),
      "--site", need("NETLIFY_TRIALS_SITE_ID"),
      "--no-build",
      "--json",
    ],
    { cwd: SITE_DIR, encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] },
  );
  const j = JSON.parse(out.slice(out.indexOf("{")));
  return String(j.deploy_url);
}

/** The alias address: stable across draft deploys. */
export async function aliasBase(): Promise<string> {
  const r = await fetch(`https://api.netlify.com/api/v1/sites/${need("NETLIFY_TRIALS_SITE_ID")}`, {
    headers: { authorization: `Bearer ${netlifyToken()}` },
  });
  const j: any = await r.json();
  return `https://${ALIAS}--${j.name}.netlify.app`;
}

/** The Netlify CLI's own login on this computer (never printed). */
export function netlifyToken(): string {
  const home = process.env.APPDATA ?? "";
  const file = join(home, "netlify", "Config", "config.json");
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    const u = c.users[c.userId];
    return u.auth.token as string;
  } catch {
    throw new Error("no Netlify CLI login found");
  }
}

/** Reads the alias's jwks.json back (kids only), until it shows the wanted kids or the shape. */
export async function readBack(base: string, want: string[] | "missing", tries = 30) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(`${base}/.well-known/jwks.json?nocache=${Date.now()}`, { redirect: "follow" });
    if (want === "missing" && r.status === 404) return { status: 404, kids: [] as string[] };
    if (r.ok) {
      const kids = ((await r.json()) as any).keys.map((k: any) => k.kid).sort();
      if (Array.isArray(want) && JSON.stringify(kids) === JSON.stringify([...want].sort()))
        return { status: r.status, kids };
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`read-back never showed ${JSON.stringify(want)}`);
}

export const kidOf = (k: "A" | "B" | "C") => String(env[`TRIALS_KID_${k}`]);
