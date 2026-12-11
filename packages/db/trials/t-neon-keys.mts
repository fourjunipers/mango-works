// Trials T1, T2 and T10 (neon-move-plan.md §8b.10) on the Neon Free project,
// with the JWKS served by the throwaway site. Run a phase at a time:
//
//   node packages/db/trials/t-neon-keys.mts t1            two keys in one set
//   node packages/db/trials/t-neon-keys.mts t2-remove     a key taken out: how long until refused
//   node packages/db/trials/t-neon-keys.mts t2-force      what makes Neon read again
//   node packages/db/trials/t-neon-keys.mts t2-down       the address answers 404
//   node packages/db/trials/t-neon-keys.mts t2-redirect   the address redirects
//   node packages/db/trials/t-neon-keys.mts t10           audience; issuer; two addresses
//
// Each writes results/<phase>.json. Times are seconds from the deploy's read-back.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { b64, signHs256, unsigned, withPayload } from "./jwt.mts";
import { aliasBase, appSql, branch, deploySite, kidOf, neonApi, publicKeys, readBack, tok, whoami, type SiteShape } from "./neon.mts";
import { APP_DB, safe } from "./neon-env.mts";
void APP_DB;

const phase = process.argv[2];
const SUB = "11111111-2222-4333-8444-555555555555";
const out: Record<string, unknown> = { phase, at: new Date().toISOString() };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const accepted = async (k: "A" | "B" | "C", extra?: Parameters<typeof tok>[2]) => {
  const r = await whoami(tok(k, "anon", extra));
  return { ok: r.status === 200, status: r.status, code: r.code };
};

async function deployAndRead(shape: SiteShape) {
  const base = await aliasBase();
  deploySite(shape);
  const want =
    shape.kind === "missing" || shape.kind === "secondOnly" ? "missing" : shape.keys.map(kidOf);
  const rb = await readBack(base, want as string[] | "missing");
  return { base, at: Date.now(), readBack: rb };
}

/** Polls until `test` says true; returns seconds from `from`, or null after `maxS`. */
async function until(from: number, test: () => Promise<boolean>, maxS: number, everyS = 10, trace?: unknown[]) {
  while ((Date.now() - from) / 1000 < maxS) {
    const r = await test();
    const s = Math.round((Date.now() - from) / 1000);
    trace?.push({ s, r });
    if (r) return s;
    await sleep(everyS * 1000);
  }
  return null;
}

async function refresh() {
  const t = Date.now();
  const r = await neonApi("PATCH", `/branches/${await branch()}/data-api/${APP_DB}`, {});
  return { status: r.status, ms: Date.now() - t };
}

async function t1() {
  // Start from {A}, as left by the setup: B is unknown.
  out.before = { A: await accepted("A"), B: await accepted("B") };
  const d = await deployAndRead({ kind: "keys", keys: ["A", "B"] });
  const trace: unknown[] = [];
  out.bAcceptedAfterS = await until(d.at, async () => (await accepted("B")).ok, 1800, 10, trace);
  out.bTrace = trace;
  // Both keys, every role, 20 times each.
  const roles = ["anon", "authenticated", "service_role", "platform_server"];
  const tally: Record<string, Record<string, number>> = {};
  for (const k of ["A", "B"] as const)
    for (const role of roles)
      for (let i = 0; i < 5; i++) {
        const r = await whoami(tok(k, role, { sub: role === "authenticated" || role === "platform_server" ? SUB : undefined }));
        const key = `${k} ${role}`;
        const got = r.status === 200 && r.body?.role === role ? "ran as role" : `${r.status} ${r.code}`;
        tally[key] = tally[key] ?? {};
        tally[key][got] = (tally[key][got] ?? 0) + 1;
      }
  out.bothKeys = tally;
  // The forgeries of step 4.1, against Neon (key C is not in the set).
  const signedA = tok("A", "authenticated", { sub: SUB });
  const set = JSON.stringify(publicKeys("A", "B"));
  const now = Math.floor(Date.now() / 1000);
  const forgeries: Record<string, string | null> = {
    "no token": null,
    "changed payload, A's signature kept": withPayload(signedA, { role: "service_role", iat: now, exp: now + 60 }),
    "key C (not in the set) under kid A": tok("C", "service_role", { kid: kidOf("A") }),
    "key C under its own kid": tok("C", "service_role"),
    "key C, no kid": tok("C", "service_role", { kid: null }),
    "alg none, kid A": unsigned({ kid: kidOf("A") }, { role: "service_role", iat: now, exp: now + 60 }),
    "alg none, no kid": unsigned({}, { role: "service_role", iat: now, exp: now + 60 }),
    "HS256, secret = the JWKS text, kid A": signHs256(set, { kid: kidOf("A") }, { role: "service_role", iat: now, exp: now + 60 }),
    "HS256, secret = the JWKS text, no kid": signHs256(set, {}, { role: "service_role", iat: now, exp: now + 60 }),
    "expired 5 min ago": tok("A", "service_role", { at: now - 360 }),
    "expired 60 s ago": tok("A", "service_role", { at: now - 120 }),
    "role that does not exist": tok("A", "postgres_admin_nope"),
    "role postgres": tok("A", "postgres"),
    "role neondb_owner": tok("A", "neondb_owner"),
    "role authenticator": tok("A", "authenticator"),
  };
  const fr: Record<string, unknown> = {};
  for (const [name, t] of Object.entries(forgeries)) {
    const r = await whoami(t);
    fr[name] = { status: r.status, code: r.code, ranAs: r.status === 200 ? r.body?.role : null, msg: r.status !== 200 ? safe(r.body?.message ?? "").slice(0, 100) : undefined };
  }
  out.forgeries = fr;
  // Recorded: edges, as T9 recorded them locally.
  const edges: Record<string, string> = {
    "key B under kid A": tok("B", "anon", { kid: kidOf("A") }),
    "key B, no kid": tok("B", "anon", { kid: null }),
    "key A, unknown kid": tok("A", "anon", { kid: "trials-zzz" }),
    "no role claim (spike: runs as anonymous)": tok("A", null),
  };
  const edgeOut: Record<string, unknown> = {};
  for (const [name, t] of Object.entries(edges)) {
    const r = await whoami(t);
    edgeOut[name] = { status: r.status, code: r.code, ranAs: r.status === 200 ? r.body?.role : null, msg: r.status !== 200 ? safe(r.body?.message ?? "").slice(0, 120) : undefined };
  }
  out.edges = edgeOut;
  const yes =
    out.bAcceptedAfterS !== null &&
    Object.values(tally).every((t) => t["ran as role"] === 5) &&
    Object.values(fr).every((x: any) => x.status >= 400 && x.status < 500);
  out.verdict = yes ? "yes" : "no";
}

async function noExpAndSkew() {
  // Clock edges from here (the trial computer's clock is compared with the database's).
  const { key } = await import("./neon-env.mts");
  const { sign } = await import("./jwt.mts");
  const A = key("A");
  const base = Math.floor(Date.now() / 1000);
  const db = await whoami(tok("A", "anon"));
  const offsetMs = db.status === 200 ? Math.round(db.body.epoch * 1000 - Date.now()) : null;
  const mk = (claims: Record<string, unknown>) => sign(A.jwk!, { kid: A.kid }, { role: "anon", ...claims });
  const cases: Record<string, string> = {
    "no exp": mk({ iat: base }),
    "no iat": mk({ exp: base + 60 }),
    "exp 5 s ago": mk({ iat: base - 65, exp: base - 5 }),
    "exp 20 s ago": mk({ iat: base - 80, exp: base - 20 }),
    "exp 29 s ago": mk({ iat: base - 89, exp: base - 29 }),
    "exp 35 s ago": mk({ iat: base - 95, exp: base - 35 }),
    "exp 60 s ago": mk({ iat: base - 120, exp: base - 60 }),
    "iat 5 s ahead": mk({ iat: base + 5, exp: base + 65 }),
    "iat 20 s ahead": mk({ iat: base + 20, exp: base + 80 }),
    "iat 29 s ahead": mk({ iat: base + 29, exp: base + 89 }),
    "iat 35 s ahead": mk({ iat: base + 35, exp: base + 95 }),
    "iat 5 min ahead": mk({ iat: base + 300, exp: base + 360 }),
    "nbf 5 s ahead": mk({ iat: base, nbf: base + 5, exp: base + 60 }),
    "nbf 35 s ahead": mk({ iat: base, nbf: base + 35, exp: base + 95 }),
    "aud set (no audience configured)": mk({ iat: base, exp: base + 60, aud: "anything" }),
    "iss set": mk({ iat: base, exp: base + 60, iss: "https://example.invalid" }),
  };
  const r: Record<string, unknown> = {};
  for (const [name, t] of Object.entries(cases)) {
    const x = await whoami(t);
    r[name] = { status: x.status, code: x.code };
  }
  return { localMinusDbOffsetMs: offsetMs === null ? null : -offsetMs, cases: r };
}

async function t2remove() {
  // From {A,B}: take A out. A fresh A token, and one A token made before the deploy (10 min).
  const early = tok("A", "anon", { life: 600 });
  out.before = { fresh: await accepted("A"), early: (await whoami(early)).status };
  const d = await deployAndRead({ kind: "keys", keys: ["B"] });
  const trace: unknown[] = [];
  out.freshARefusedAfterS = await until(d.at, async () => !(await accepted("A")).ok, 3600, 15, trace);
  out.earlyTokenAfterThat = await whoami(early).then((r) => ({ status: r.status, code: r.code }));
  out.trace = trace;
  out.bStillAccepted = await accepted("B");
}

async function t2force() {
  // From {B} (A removed an hour ago, still accepted): serve {C}, then try each
  // lever in turn and see whether A and B are dropped and C taken up.
  const state = async () => ({ A: (await accepted("A")).ok, B: (await accepted("B")).ok, C: (await accepted("C")).ok });
  const d = await deployAndRead({ kind: "keys", keys: ["C"] });
  out.straightAfterDeploy = await state();
  out.refresh = await refresh();
  out.afterRefresh = await state();
  await sleep(30_000);
  out.afterRefreshPlus30s = await state();
  // The JWKS entry deleted and added again (same address).
  const list = await neonApi("GET", "/jwks");
  const entry = (list.body?.jwks ?? [])[0];
  const del = await neonApi("DELETE", `/jwks/${entry.id}`);
  await sleep(5000);
  out.afterDelete = { del: del.status, ...(await state()) };
  const add = await neonApi("POST", "/jwks", { jwks_url: entry.jwks_url, provider_name: entry.provider_name });
  out.add = { status: add.status, ops: (add.body?.operations ?? []).map((o: any) => o.action) };
  const trace: unknown[] = [];
  const t0 = Date.now();
  out.afterReAddDroppedAAfterS = await until(t0, async () => {
    const s = await state();
    trace.push(s);
    return !s.A && !s.B && s.C;
  }, 900, 15);
  out.reAddTrace = trace.slice(-5);
  out.final = await state();
  void d;
}

async function t2down() {
  // From {C}: the address answers 404. Keys already held, a key not yet
  // seen, and a refresh while it is down.
  const maxS = Number(process.argv[3] ?? 600);
  const state = async () => ({ A: (await accepted("A")).ok, C: (await accepted("C")).ok, Cstatus: (await accepted("C")).status, Astatus: (await accepted("A")).status });
  const d = await deployAndRead({ kind: "missing" });
  out.straightAfter404 = await state();
  const trace: unknown[] = [];
  out.cRefusedWithinS = await until(d.at, async () => !(await accepted("C")).ok, maxS, 30, trace);
  out.afterWait = await state();
  out.refreshWhileDown = await refresh();
  out.afterRefreshWhileDown = await state();
  await sleep(30_000);
  out.afterRefreshWhileDownPlus30s = await state();
  // Back up with {C}.
  const u = await deployAndRead({ kind: "keys", keys: ["C"] });
  out.straightAfterBackUp = await state();
  const t2: unknown[] = [];
  out.cBackAfterS = await until(u.at, async () => (await accepted("C")).ok, 900, 15, t2);
  if (out.cBackAfterS === null) {
    out.refreshAfterBackUp = await refresh();
    out.afterRefreshBackUp = await state();
  }
}

async function t2down2() {
  // From {C} up: the address answers 404 and only C tokens (a known kid) are
  // sent for maxS; then one token with a kid Neon has not seen (key A); then up again.
  const maxS = Number(process.argv[3] ?? 600);
  const d = await deployAndRead({ kind: "missing" });
  const trace: unknown[] = [];
  out.cRefusedWithinS = await until(d.at, async () => !(await accepted("C")).ok, maxS, 30, trace);
  out.cTrace = trace.length;
  const unknown = await accepted("A");
  out.oneUnknownKidToken = unknown;
  out.cAfterUnknownKid = [];
  for (let i = 0; i < 4; i++) {
    (out.cAfterUnknownKid as unknown[]).push(await accepted("C"));
    await sleep(3000);
  }
  // Up again: is C back by itself (a C token is now an unknown kid)?
  const u = await deployAndRead({ kind: "keys", keys: ["C"] });
  out.cAfterBackUp = await accepted("C");
  out.cBackAfterS = await until(u.at, async () => (await accepted("C")).ok, 600, 10);
}

async function t2interval() {
  // How soon after the address goes 404 a held key is refused, polled every
  // 2 s, several times; and how soon after it is back the key is taken again.
  const cycles = Number(process.argv[3] ?? 3);
  const rows = [];
  for (let i = 0; i < cycles; i++) {
    const up = await deployAndRead({ kind: "keys", keys: ["C"] });
    const back = await until(up.at, async () => (await accepted("C")).ok, 600, 2);
    await sleep(20_000);
    const down = await deployAndRead({ kind: "missing" });
    const gone = await until(down.at, async () => !(await accepted("C")).ok, 600, 2);
    rows.push({ cycle: i + 1, acceptedAfterUpS: back, refusedAfterDownS: gone });
    console.log(JSON.stringify(rows.at(-1)));
  }
  out.cycles = rows;
  const up = await deployAndRead({ kind: "keys", keys: ["C"] });
  out.finalUpAcceptedAfterS = await until(up.at, async () => (await accepted("C")).ok, 600, 2);
}

/** Keeps keys in use (a call every 2 s each) until stopped. */
function keepAlive(keys: ("A" | "B" | "C")[]) {
  let on = true;
  const loop = (async () => {
    while (on) {
      for (const k of keys) await accepted(k);
      await sleep(2000);
    }
  })();
  return async () => {
    on = false;
    await loop;
  };
}

async function t2idle() {
  // Outage: C kept in use through the 404 deploy, then left idle N seconds, then one call.
  const waits = (process.argv[3] ?? "10,20,30,45,60,120").split(",").map(Number);
  const rows = [];
  for (const n of waits) {
    const up = await deployAndRead({ kind: "keys", keys: ["C"] });
    await until(up.at, async () => (await accepted("C")).ok, 600, 2);
    const stop = keepAlive(["C"]);
    await deployAndRead({ kind: "missing" });
    await stop();
    const stillAtStop = (await accepted("C")).ok;
    const t = Date.now();
    await sleep(n * 1000);
    const after = await accepted("C");
    const again = await accepted("C");
    rows.push({ idleS: n, okWhenIdleBegan: stillAtStop, okAfterIdle: after.ok, status: after.status, secondCall: again.ok, measuredIdleS: Math.round((Date.now() - t) / 1000) });
    console.log(JSON.stringify(rows.at(-1)));
  }
  out.outage = rows;
  // Removal: B and C in use, the set becomes {C}; C stays in use, B idle N s.
  const rem = [];
  for (const n of [20, 45, 90]) {
    const up = await deployAndRead({ kind: "keys", keys: ["B", "C"] });
    await until(up.at, async () => (await accepted("B")).ok && (await accepted("C")).ok, 600, 2);
    const stopB = keepAlive(["B"]);
    const stopC = keepAlive(["C"]);
    await deployAndRead({ kind: "keys", keys: ["C"] });
    await stopB();
    const bAtStop = (await accepted("B")).ok;
    await sleep(n * 1000);
    const b = await accepted("B");
    await stopC();
    rem.push({ bIdleS: n, bOkWhenIdleBegan: bAtStop, bOkAfterIdle: b.ok, status: b.status, cOk: (await accepted("C")).ok });
    console.log(JSON.stringify(rem.at(-1)));
  }
  out.removal = rem;
  const up = await deployAndRead({ kind: "keys", keys: ["A", "B"] });
  out.restoredAB = await until(up.at, async () => (await accepted("A")).ok && (await accepted("B")).ok, 600, 2);
  await refresh();
}

async function burst(k: "A" | "B" | "C", n: number) {
  const t: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const r = await whoami(tok(k, "anon"));
    t[r.status] = (t[r.status] ?? 0) + 1;
  }
  return t;
}

async function t2model() {
  const knownS = Number(process.argv[3] ?? 300);
  const idleS = Number(process.argv[4] ?? 300);
  // 1. {C} served; a refresh clears every cache; C used 60 times.
  await deployAndRead({ kind: "keys", keys: ["C"] });
  out.refresh = await refresh();
  out.warm = await burst("C", 60);
  // 2. Down; only C (a key every instance now holds) for knownS.
  const down = await deployAndRead({ kind: "missing" });
  const known: Record<string, number> = {};
  while ((Date.now() - down.at) / 1000 < knownS) {
    const r = await whoami(tok("C", "anon"));
    known[r.status] = (known[r.status] ?? 0) + 1;
    await sleep(5000);
  }
  out.downKnownOnly = { seconds: knownS, ...known };
  // 3. Unknown-kid tokens (key A) while down; then C again.
  out.downUnknownKid = await burst("A", 30);
  out.downCAfterUnknown = await burst("C", 60);
  // 4. C idle, still down.
  await sleep(idleS * 1000);
  out.downCAfterIdle = { idleS, ...(await burst("C", 20)) };
  // 5. Up again: how soon is C accepted by every instance (20 in a row)?
  const up = await deployAndRead({ kind: "keys", keys: ["C"] });
  let run = 0;
  const firstOk = await until(up.at, async () => {
    run = (await accepted("C")).ok ? run + 1 : 0;
    return run >= 20;
  }, 600, 0.5);
  out.upTwentyInARowAfterS = firstOk;
}

async function t2redirect() {
  // The registered address redirects (301 or 302) to keys.json holding {A,B,C};
  // C is a key Neon has not seen, so a C token makes it read the address.
  const rows = [];
  for (const status of [302, 301] as const) {
    const base = await aliasBase();
    deploySite({ kind: "keys", keys: ["A", "B"] });
    await readBack(base, [kidOf("A"), kidOf("B")]);
    await refresh();
    const cBefore = await burst("C", 10);
    deploySite({ kind: "redirect", keys: ["A", "B", "C"], status });
    const hop = await fetch(`${base}/.well-known/jwks.json`, { redirect: "manual" });
    const t0 = Date.now();
    const accepted = await until(t0, async () => (await whoami(tok("C", "anon"))).status === 200, 180, 3);
    const later = await burst("C", 20);
    rows.push({ status, servedHop: `${hop.status} -> ${hop.headers.get("location")}`, cBefore, cAcceptedAfterS: accepted, cLater: later, aStill: await burst("A", 10) });
    console.log(JSON.stringify(rows.at(-1)));
  }
  out.rows = rows;
  deploySite({ kind: "keys", keys: ["A", "B"] });
}

async function t10() {
  out.skew = await noExpAndSkew();
  // Audience: the JWKS entry made again with jwt_audience.
  const list = await neonApi("GET", "/jwks");
  const entry = (list.body?.jwks ?? [])[0];
  out.entryBefore = { id: entry?.id, aud: entry?.jwt_audience ?? null };
  const d = await deployAndRead({ kind: "keys", keys: ["A", "B"] });
  await refresh();
  await until(d.at, async () => (await accepted("A")).ok, 1800, 10);
  const del = await neonApi("DELETE", `/jwks/${entry.id}`);
  const add = await neonApi("POST", "/jwks", { jwks_url: entry.jwks_url, provider_name: entry.provider_name, jwt_audience: "mango-trials" });
  out.reAddWithAudience = { del: del.status, add: add.status, body: add.status >= 300 ? safe(JSON.stringify(add.body)).slice(0, 300) : undefined };
  await sleep(10_000);
  await refresh();
  const aud = async (a: unknown) => {
    const r = await whoami(tok("A", "anon", { extra: a === undefined ? {} : { aud: a } }));
    return { status: r.status, code: r.code };
  };
  const tries: unknown[] = [];
  // Give it time to apply (the add returns an apply_config operation).
  let audResult: Record<string, unknown> = {};
  for (let i = 0; i < 20; i++) {
    audResult = {
      right: await aud("mango-trials"),
      wrong: await aud("mango-live"),
      none: await aud(undefined),
      list: await aud(["mango-live", "mango-trials"]),
    };
    tries.push(audResult);
    if ((audResult.wrong as any).status !== 200) break;
    await sleep(15_000);
  }
  out.audience = audResult;
  out.audienceTries = tries.length;
  out.issuerField = "none in Neon's API (add-project-jwks has no issuer field)";
  // Two addresses at once (T1's fallback): jwks.json {A} and keys.json {C}.
  const base = d.base;
  const after = await neonApi("GET", "/jwks");
  const cur = (after.body?.jwks ?? [])[0];
  await neonApi("DELETE", `/jwks/${cur.id}`);
  const one = await neonApi("POST", "/jwks", { jwks_url: `${base}/.well-known/jwks.json`, provider_name: "mango-trials" });
  const two = await neonApi("POST", "/jwks", { jwks_url: `${base}/keys.json`, provider_name: "mango-trials-second" });
  out.twoEntries = { one: one.status, two: two.status, twoBody: two.status >= 300 ? safe(JSON.stringify(two.body)).slice(0, 300) : undefined };
  deploySite({ kind: "two", keys: ["A"], second: ["C"] });
  await readBack(base, [kidOf("A")]);
  await refresh();
  const tr: unknown[] = [];
  const at = Date.now();
  out.twoAddresses = {
    cAcceptedAfterS: await until(at, async () => (await accepted("C")).ok, 1200, 15, tr),
    A: await accepted("A"),
  };
  out.entriesNow = ((await neonApi("GET", "/jwks")).body?.jwks ?? []).map((j: any) => ({ url: j.jwks_url.replace(/^https:\/\/[^/]+/, ""), aud: j.jwt_audience ?? null }));
}

async function jwksEntries() {
  const r = await neonApi("GET", "/jwks");
  return (r.body?.jwks ?? []).map((j: any) => ({ id: j.id as string, path: String(j.jwks_url).replace(/^https:\/\/[^/]+/, ""), url: j.jwks_url as string, aud: j.jwt_audience ?? null }));
}

async function t2two() {
  const base = await aliasBase();
  out.entriesBefore = (await jwksEntries()).map((e) => e.path);
  // A second address for the same Data API.
  deploySite({ kind: "two", keys: ["C"], second: ["B"] });
  await readBack(base, [kidOf("C")]);
  const add = await neonApi("POST", "/jwks", { jwks_url: `${base}/keys.json`, provider_name: "mango-trials-second" });
  out.addSecond = { status: add.status, body: add.status >= 300 ? safe(JSON.stringify(add.body)).slice(0, 300) : undefined, ops: (add.body?.operations ?? []).map((o: any) => o.action) };
  out.entriesAfterAdd = (await jwksEntries()).map((e) => e.path);
  if (add.status >= 300) return;
  await sleep(15_000);
  out.refresh1 = await refresh();
  // Is the second address used? jwks.json has C, keys.json has B.
  out.secondUsed = { C: await burst("C", 20), B: await burst("B", 20) };
  // The same set at both; then the first address down.
  deploySite({ kind: "two", keys: ["C"], second: ["C"] });
  await readBack(base, [kidOf("C")]);
  out.refresh2 = await refresh();
  out.warm = await burst("C", 60);
  const down = await deployAndRead({ kind: "secondOnly", second: ["C"] });
  void down;
  out.firstDownKnown = await burst("C", 30);
  out.firstDownUnknownKid = await burst("A", 30);
  out.firstDownCAfterUnknown = await burst("C", 60);
  await sleep(120_000);
  out.firstDownCAfterIdle120 = await burst("C", 20);
  out.refreshWhileFirstDown = await refresh();
  out.firstDownCAfterRefresh = await burst("C", 60);
  // And the other way round: first up, second down.
  deploySite({ kind: "keys", keys: ["C"] });
  await readBack(base, [kidOf("C")]);
  out.refresh3 = await refresh();
  out.secondDownCAfterRefresh = await burst("C", 60);
}

async function t2triggers() {
  // A removed while in use; then each would-be trigger; then the refresh.
  await deployAndRead({ kind: "keys", keys: ["A", "B"] });
  out.refresh0 = await refresh();
  out.warm = { A: await burst("A", 40), B: await burst("B", 40) };
  await deployAndRead({ kind: "keys", keys: ["B"] });
  out.afterRemove = await burst("A", 20);
  await appSql(`create schema if not exists trial_ddl; create table trial_ddl.t (id int); drop table trial_ddl.t; drop schema trial_ddl;`);
  await sleep(30_000);
  out.afterDdlThrowawaySchema = await burst("A", 30);
  await appSql(`create table public.trial_ddl_t (id int); drop table public.trial_ddl_t;`);
  await sleep(30_000);
  out.afterDdlPublic = await burst("A", 30);
  await appSql(`notify pgrst, 'reload schema'; notify pgrst, 'reload config';`);
  await sleep(30_000);
  out.afterNotifyPgrst = await burst("A", 30);
  const t = Date.now();
  out.refresh = await refresh();
  out.afterRefresh = { A: await burst("A", 30), B: await burst("B", 30), secondsFromRefreshStart: Math.round((Date.now() - t) / 1000) };
}

async function t1extra() {
  // The T9 forgeries T1 left out, against Neon (set {A,B} served).
  const { publicPem, publicOf } = await import("./jwt.mts");
  const { key } = await import("./neon-env.mts");
  await deployAndRead({ kind: "keys", keys: ["A", "B"] });
  await refresh();
  await burst("A", 10);
  const A = key("A");
  const pubA = publicOf(A.jwk!, A.kid!);
  const now = Math.floor(Date.now() / 1000);
  const body = { role: "service_role", iat: now, exp: now + 60 };
  const cases: Record<string, string> = {
    "HS256, secret = key A's public JWK text": signHs256(JSON.stringify(pubA), { kid: kidOf("A") }, body),
    "HS256, secret = key A's public PEM": signHs256(publicPem(pubA), { kid: kidOf("A") }, body),
    "HS256, secret = key A's x coordinate": signHs256(String(pubA.x), { kid: kidOf("A") }, body),
  };
  const r: Record<string, unknown> = {};
  for (const [n, t] of Object.entries(cases)) {
    const x = await whoami(t);
    r[n] = { status: x.status, code: x.code, msg: safe(x.body?.message ?? "").slice(0, 80) };
  }
  // No role: which role does it run as? Granted to anonymous for this call only.
  await appSql(`grant execute on function public.trial_whoami() to anonymous`);
  await refresh();
  const nr = await whoami(tok("A", null));
  await appSql(`revoke execute on function public.trial_whoami() from anonymous`);
  await refresh();
  r["no role claim"] = { status: nr.status, ranAs: nr.status === 200 ? nr.body?.role : null, note: "runs as Neon's anonymous; refused only by grants" };
  r["no role claim, grant revoked again"] = await whoami(tok("A", null)).then((x) => ({ status: x.status, code: x.code }));
  out.extra = r;
}

async function t2triggers2() {
  const triggers: Record<string, () => Promise<unknown>> = {
    "none (control)": async () => null,
    "DDL in a throwaway schema": () => appSql(`create schema if not exists trial_ddl; create table trial_ddl.t (id int); drop table trial_ddl.t; drop schema trial_ddl;`),
    "DDL in public": () => appSql(`create table public.trial_ddl_t (id int); drop table public.trial_ddl_t;`),
    "notify pgrst, 'reload schema'": () => appSql(`notify pgrst, 'reload schema'`),
    "Data API refresh (PATCH {})": () => refresh(),
  };
  const only = process.argv[3];
  const rows: Record<string, unknown> = {};
  for (const [name, fire] of Object.entries(triggers)) {
    if (only && !name.startsWith(only)) continue;
    // Reset: {A,B}, a refresh, A accepted 30 in a row.
    await deployAndRead({ kind: "keys", keys: ["A", "B"] });
    await refresh();
    let run = 0;
    await until(Date.now(), async () => ((run = (await accepted("A")).ok ? run + 1 : 0), run >= 30), 300, 0.2);
    // Remove A; A still in use.
    await deployAndRead({ kind: "keys", keys: ["B"] });
    const before = await burst("A", 20);
    const t0 = Date.now();
    await fire();
    const series: string[] = [];
    while (Date.now() - t0 < 90_000) {
      const b = await burst("A", 10);
      series.push(`${Math.round((Date.now() - t0) / 1000)}s:${b["200"] ?? 0}/10`);
      await sleep(5000);
    }
    rows[name] = { beforeTrigger: before, acceptedOf10Over90s: series.join(" ") };
    console.log(name, JSON.stringify(rows[name]));
  }
  out.triggers = rows;
  await deployAndRead({ kind: "keys", keys: ["A", "B"] });
  await refresh();
}

async function t2drop() {
  const levers: Record<string, () => Promise<unknown>> = {
    refresh: () => refresh(),
    "delete and re-add the JWKS entry": async () => {
      const [e] = await jwksEntries();
      const del = await neonApi("DELETE", `/jwks/${e.id}`);
      const add = await neonApi("POST", "/jwks", { jwks_url: e.url, provider_name: "mango-trials" });
      return { del: del.status, add: add.status };
    },
    "a new address, the old entry deleted": async () => {
      // The same {B} at keys.json too; register it; delete every other entry.
      const base = await aliasBase();
      deploySite({ kind: "two", keys: ["B"], second: ["B"] });
      await readBack(base, [kidOf("B")]);
      const add = await neonApi("POST", "/jwks", { jwks_url: `${base}/keys.json`, provider_name: "mango-trials-new" });
      const dels = [];
      for (const e of await jwksEntries()) if (!e.url.endsWith("/keys.json")) dels.push((await neonApi("DELETE", `/jwks/${e.id}`)).status);
      return { add: add.status, dels, entries: (await jwksEntries()).map((e) => e.path) };
    },
    "the Data API switched off and on": async () => {
      const b = await branch();
      const entries = await jwksEntries();
      const url = entries.find((e) => e.path === "/.well-known/jwks.json")?.url ?? entries[0].url;
      const del = await neonApi("DELETE", `/branches/${b}/data-api/${APP_DB}`);
      await sleep(5000);
      const add = await neonApi("POST", `/branches/${b}/data-api/${APP_DB}`, { auth_provider: "external", jwks_url: url, provider_name: "mango-trials", add_default_grants: false });
      return { del: del.status, add: add.status, addBody: add.status >= 300 ? safe(JSON.stringify(add.body)).slice(0, 200) : undefined, entries: (await jwksEntries()).map((e) => e.path) };
    },
  };
  const want = (process.argv[3] ?? "").split(";").filter(Boolean);
  const plan: [number, string][] = want.length
    ? want.map((w) => { const [r, ...n] = w.split(":"); return [Number(r), n.join(":")] as [number, string]; })
    : [1, 2].flatMap((r) => Object.keys(levers).slice(0, 2).map((n) => [r, n] as [number, string]));
  const rows: unknown[] = [];
  for (const [round, name] of plan) {
    const pull = levers[name];
    if (!pull) throw new Error(`lever: ${Object.keys(levers).join(" | ")}`);
    {
      // A clean start: one entry, jwks.json, serving {A,B}.
      for (const e of await jwksEntries()) if (e.path !== "/.well-known/jwks.json") await neonApi("DELETE", `/jwks/${e.id}`);
      if (!(await jwksEntries()).length) await neonApi("POST", "/jwks", { jwks_url: `${await aliasBase()}/.well-known/jwks.json`, provider_name: "mango-trials" });
      await deployAndRead({ kind: "keys", keys: ["A", "B"] });
      await refresh();
      let run = 0;
      await until(Date.now(), async () => ((run = (await accepted("A")).ok && (await accepted("B")).ok ? run + 1 : 0), run >= 20), 300, 0.2);
      await deployAndRead({ kind: "keys", keys: ["B"] });
      const before = await burst("A", 20);
      const t0 = Date.now();
      const res = await pull();
      // Until A is refused 20 in a row with B accepted, at most 10 min.
      let r2 = 0;
      const outage: string[] = [];
      const done = await until(t0, async () => {
        const a = (await accepted("A")).ok;
        const b = (await accepted("B")).ok;
        if (!b) outage.push(String(Math.round((Date.now() - t0) / 1000)));
        r2 = !a && b ? r2 + 1 : 0;
        return r2 >= 20;
      }, 600, 0.5);
      const row = { round, lever: name, result: res, aBefore: before, aDroppedForGoodAfterS: done, bRefusedAtS: outage.length ? `${outage[0]}..${outage.at(-1)} (${outage.length} calls)` : "never" };
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
  out.rows = rows;
  await deployAndRead({ kind: "keys", keys: ["A", "B"] });
  await refresh();
}

async function t10aud() {
  // jwt_audience on a fresh address (Neon caches by address), old entry deleted.
  const base = await aliasBase();
  deploySite({ kind: "two", keys: ["A", "B"], second: ["A", "B"] });
  await readBack(base, [kidOf("A"), kidOf("B")]);
  const add = await neonApi("POST", "/jwks", { jwks_url: `${base}/keys.json`, provider_name: "mango-trials-aud", jwt_audience: "mango-trials" });
  out.add = { status: add.status, aud: add.body?.jwks?.jwt_audience ?? null };
  for (const e of await jwksEntries()) if (!e.url.endsWith("/keys.json")) await neonApi("DELETE", `/jwks/${e.id}`);
  out.entries = await jwksEntries();
  const aud = async (a: unknown) => (await whoami(tok("A", "anon", { extra: a === undefined ? {} : { aud: a } }))).status;
  const t0 = Date.now();
  const series: unknown[] = [];
  let last: Record<string, number> = {};
  while ((Date.now() - t0) / 1000 < 300) {
    last = { right: await aud("mango-trials"), wrong: await aud("mango-live"), none: await aud(undefined), list: await aud(["mango-live", "mango-trials"]), wrongList: await aud(["mango-live"]) };
    series.push({ s: Math.round((Date.now() - t0) / 1000), ...last });
    if (last.wrong !== 200 && last.right === 200) break;
    await sleep(15_000);
  }
  out.series = series;
  out.final = last;
  // Back to one entry, jwks.json, no audience.
  await neonApi("POST", "/jwks", { jwks_url: `${base}/.well-known/jwks.json`, provider_name: "mango-trials" });
  for (const e of await jwksEntries()) if (e.url.endsWith("/keys.json")) await neonApi("DELETE", `/jwks/${e.id}`);
  out.entriesAfter = (await jwksEntries()).map((e) => e.path);
}

const phases: Record<string, () => Promise<void>> = {
  t1, "t2-remove": t2remove, "t2-force": t2force, "t2-down": t2down, "t2-down2": t2down2, "t2-interval": t2interval, "t2-idle": t2idle, "t2-model": t2model, "t2-two": t2two, "t2-triggers": t2triggers, "t2-triggers2": t2triggers2, "t2-drop": t2drop, "t1-extra": t1extra, "t10-aud": t10aud, "t2-redirect": t2redirect, t10,
};
if (!phases[phase]) throw new Error(`phase: ${Object.keys(phases).join(", ")}`);
try {
  await phases[phase]();
} finally {
  const text = safe(JSON.stringify(out, null, 2)).replace(/ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech/g, "<endpoint>");
  mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
  writeFileSync(join(import.meta.dirname, "results", `${phase}.json`), text + "\n");
  console.log(text.length > 6000 ? text.slice(0, 6000) + "\n…" : text);
}
void b64;
