// Trial T9 (neon-move-plan.md §8b.10): the local PostgREST, given an ES256 key
// set of two keys, accepts a token from either and refuses step 4.1's
// forgeries. Starts its own compose project on ports from 56530 and leaves it
// running for the caller to stop (npm scripts below). Keys are made fresh and
// never written to disk or printed.
//
//   node packages/db/trials/t9-local-postgrest.mts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import {
  claims,
  jwks,
  newKeyPair,
  now,
  publicPem,
  sign,
  signHs256,
  unsigned,
  withPayload,
} from "./jwt.mts";

const STACK = join(import.meta.dirname, "../stack");
const PROJECT = "mw-neon-trials";
const PORTS = { db: 56532, rest: 56533, admin: 56535 };
const DB = `postgresql://postgres:postgres@127.0.0.1:${PORTS.db}/postgres`;
const REST = `http://127.0.0.1:${PORTS.rest}`;

const A = newKeyPair("trial-a");
const B = newKeyPair("trial-b");
const S = newKeyPair("trial-stranger");
const SET = jwks(A.publicJwk, B.publicJwk);

function compose(...args: string[]) {
  execFileSync("docker", ["compose", "-f", join(STACK, "compose.yaml"), ...args], {
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      MW_STACK_PROJECT: PROJECT,
      MW_STACK_DB_PORT: String(PORTS.db),
      MW_STACK_REST_PORT: String(PORTS.rest),
      MW_STACK_REST_ADMIN_PORT: String(PORTS.admin),
      // PostgREST reads a JSON value here as a JWK set.
      MW_STACK_JWT_SECRET: JSON.stringify(SET),
    },
  });
}

async function sql(text: string) {
  const c = new pg.Client({ connectionString: DB });
  await c.connect();
  try {
    return (await c.query(text)).rows;
  } finally {
    await c.end();
  }
}

async function call(token: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const r = await fetch(`${REST}/rpc/trial_whoami`, {
    method: "POST",
    headers,
    body: "{}",
  });
  const text = await r.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* text */
  }
  const code =
    body && typeof body === "object" && "code" in body
      ? String((body as { code: unknown }).code)
      : null;
  return { status: r.status, code, body };
}

async function main() {
  // Always a fresh volume: the bootstrap runs at first start.
  compose("down", "-v");
  compose("up", "-d", "--build", "--wait");
  await sql(`
    -- PostgREST exposes public and platform (as on Neon); the schema must
    -- exist for its cache to load. The baseline is not needed for T9.
    create schema if not exists platform;
    grant usage on schema platform to anon, authenticated, service_role, platform_server;
    create or replace function public.trial_whoami() returns jsonb
    language sql stable as $$
      select jsonb_build_object(
        'role', current_user,
        'sub', current_setting('request.jwt.claims', true)::jsonb ->> 'sub')
    $$;
    revoke all on function public.trial_whoami() from public;
    grant execute on function public.trial_whoami()
      to anon, authenticated, service_role, platform_server;
    notify pgrst, 'reload schema';`);
  // Wait for the schema cache to hold it.
  const good = sign(A.privateJwk, { kid: A.kid }, claims("anon", 600));
  for (let i = 0; i < 120; i++) {
    const ready = await fetch(`http://127.0.0.1:${PORTS.admin}/ready`).then((r) => r.status, () => 0);
    if (ready === 200 && (await call(good)).status === 200) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const sub = "11111111-2222-4333-8444-555555555555";
  const t = now();
  const signedA = sign(A.privateJwk, { kid: A.kid }, claims("authenticated", 60, sub));
  const pemA = publicPem(A.publicJwk);
  const cases: { name: string; token: string | null; expect: "accept" | "refuse" | "record"; role?: string }[] = [
    // What must work: each role, from either key (the rotation overlap).
    { name: "key A, anon, 10 min", token: sign(A.privateJwk, { kid: A.kid }, claims("anon", 600)), expect: "accept", role: "anon" },
    { name: "key A, authenticated + sub, 60 s", token: signedA, expect: "accept", role: "authenticated" },
    { name: "key A, service_role, 60 s", token: sign(A.privateJwk, { kid: A.kid }, claims("service_role", 60)), expect: "accept", role: "service_role" },
    { name: "key A, platform_server + sub, 60 s", token: sign(A.privateJwk, { kid: A.kid }, claims("platform_server", 60, sub)), expect: "accept", role: "platform_server" },
    { name: "key B, anon", token: sign(B.privateJwk, { kid: B.kid }, claims("anon", 600)), expect: "accept", role: "anon" },
    { name: "key B, authenticated + sub", token: sign(B.privateJwk, { kid: B.kid }, claims("authenticated", 60, sub)), expect: "accept", role: "authenticated" },
    { name: "key B, service_role", token: sign(B.privateJwk, { kid: B.kid }, claims("service_role", 60)), expect: "accept", role: "service_role" },
    // Step 4.1's forgeries.
    { name: "no token", token: null, expect: "refuse" },
    { name: "changed payload (authenticated -> service_role), A's signature kept", token: withPayload(signedA, claims("service_role", 60)), expect: "refuse" },
    { name: "a stranger's key under kid A", token: sign(S.privateJwk, { kid: A.kid }, claims("service_role", 60)), expect: "refuse" },
    { name: "a stranger's key under its own kid", token: sign(S.privateJwk, { kid: S.kid }, claims("service_role", 60)), expect: "refuse" },
    { name: "a stranger's key, no kid", token: sign(S.privateJwk, {}, claims("service_role", 60)), expect: "refuse" },
    { name: "alg none, kid A", token: unsigned({ kid: A.kid }, claims("service_role", 60)), expect: "refuse" },
    { name: "alg none, no kid", token: unsigned({}, claims("service_role", 60)), expect: "refuse" },
    { name: "HS256, secret = the JWKS text", token: signHs256(JSON.stringify(SET), { kid: A.kid }, claims("service_role", 60)), expect: "refuse" },
    { name: "HS256, secret = key A's public JWK text", token: signHs256(JSON.stringify(A.publicJwk), { kid: A.kid }, claims("service_role", 60)), expect: "refuse" },
    { name: "HS256, secret = key A's public PEM", token: signHs256(pemA, { kid: A.kid }, claims("service_role", 60)), expect: "refuse" },
    { name: "HS256, secret = key A's x coordinate", token: signHs256(String(A.publicJwk.x), { kid: A.kid }, claims("service_role", 60)), expect: "refuse" },
    { name: "HS256, no kid, secret = the JWKS text", token: signHs256(JSON.stringify(SET), {}, claims("service_role", 60)), expect: "refuse" },
    { name: "expired 5 min ago", token: sign(A.privateJwk, { kid: A.kid }, claims("service_role", 60, undefined, t - 360)), expect: "refuse" },
    { name: "expired 60 s ago", token: sign(A.privateJwk, { kid: A.kid }, { role: "service_role", iat: t - 120, exp: t - 60 }), expect: "refuse" },
    { name: "no role claim", token: sign(A.privateJwk, { kid: A.kid }, claims(null, 60)), expect: "refuse" },
    { name: "role that does not exist", token: sign(A.privateJwk, { kid: A.kid }, claims("postgres_admin_nope", 60)), expect: "refuse" },
    { name: "role postgres (superuser)", token: sign(A.privateJwk, { kid: A.kid }, claims("postgres", 60)), expect: "refuse" },
    // Recorded, not judged: what the local PostgREST does at the edges.
    { name: "key B under kid A (trusted key, wrong kid)", token: sign(B.privateJwk, { kid: A.kid }, claims("anon", 60)), expect: "record" },
    { name: "key B, no kid", token: sign(B.privateJwk, {}, claims("anon", 60)), expect: "record" },
    { name: "key A, unknown kid", token: sign(A.privateJwk, { kid: "trial-zzz" }, claims("anon", 60)), expect: "record" },
    { name: "expired 10 s ago (skew allowance?)", token: sign(A.privateJwk, { kid: A.kid }, { role: "anon", iat: t - 70, exp: t - 10 }), expect: "record" },
    { name: "no exp claim", token: sign(A.privateJwk, { kid: A.kid }, { role: "anon", iat: t }), expect: "record" },
    { name: "nbf 5 min ahead", token: sign(A.privateJwk, { kid: A.kid }, { role: "anon", iat: t, nbf: t + 300, exp: t + 600 }), expect: "record" },
    { name: "iat 5 min ahead", token: sign(A.privateJwk, { kid: A.kid }, { role: "anon", iat: t + 300, exp: t + 600 }), expect: "record" },
  ];

  const results = [];
  let failed = 0;
  for (const c of cases) {
    const r = await call(c.token);
    const accepted = r.status === 200;
    const ranAs =
      accepted && r.body && typeof r.body === "object" ? (r.body as { role?: string; sub?: string }) : null;
    let pass = true;
    if (c.expect === "accept") pass = accepted && ranAs?.role === c.role && (!c.name.includes("sub") || ranAs?.sub === sub);
    // A refusal is the token's own (401 or 403), never a 5xx standing in.
    if (c.expect === "refuse") pass = r.status === 401 || r.status === 403;
    if (!pass) failed++;
    results.push({
      case: c.name,
      expect: c.expect,
      status: r.status,
      code: r.code,
      ranAs: ranAs?.role ?? null,
      sub: ranAs?.sub ?? null,
      pass: c.expect === "record" ? null : pass,
    });
  }
  const version = await fetch(`${REST}/`, { method: "HEAD" }).then((r) => r.headers.get("server"));
  console.table(results.map((r) => ({ ...r, case: r.case.slice(0, 60) })));
  const out = {
    trial: "T9",
    at: new Date().toISOString(),
    postgrest: version,
    keys: "two ES256 keys (trial-a, trial-b) in one JWKS, made fresh for the run",
    failed,
    results,
  };
  mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
  writeFileSync(join(import.meta.dirname, "results/t9.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(failed === 0 ? "T9: YES" : `T9: NO (${failed} failed)`);
  process.exitCode = failed === 0 ? 0 : 1;
}

await main();
