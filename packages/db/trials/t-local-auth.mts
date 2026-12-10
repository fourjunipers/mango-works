// Trials T6, T7, T8 and T4's sign-up race (neon-move-plan.md §8b.10), on the
// local stack's database with Better Auth 1.7.28. Writes results/local-auth.json.
//
//   node packages/db/trials/t-local-auth.mts            (T8 waits about 5.5 min)
//   node packages/db/trials/t-local-auth.mts --no-t8
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APIError } from "better-auth/api";
import { app, Browser, count, pool, resetAuthSchema, sleep, superSql } from "./ba.mts";

const PW = "correct-horse-battery-1";
const mail = (tag: string) => `${tag}-${randomUUID().slice(0, 8)}@trial.invalid`;
const out: Record<string, unknown> = { at: new Date().toISOString(), betterAuth: "1.7.28" };
const verdict: Record<string, boolean> = {};

async function userId(email: string) {
  const r = await superSql<{ id: string }>(`select id from better_auth."user" where email = $1`, [email]);
  return r.map((x) => x.id);
}
const sessionsOf = async (email: string) =>
  count("session", `"userId" in (select id from better_auth."user" where email = $1)`, [email]);

// ---------- T6: the session-create before-hook can refuse ----------
async function t6() {
  // Refusals are keyed by user id (sign-in) or by a "refuse the next one"
  // switch (sign-up, whose user id is not known before).
  const refuse = new Map<string, "false" | "api" | "throw">();
  let refuseNext: "false" | "api" | "throw" | null = null;
  const seen: { userId: string; userVisibleFromAnotherConnection: boolean; userVisibleThroughHookContext: boolean }[] = [];
  const hook = async (s: Record<string, unknown>, ctx: any) => {
    const id = String(s.userId);
    // What the link (D3) would see if it ran on its own connection.
    const visible = (await superSql(`select 1 from better_auth."user" where id = $1`, [id])).length === 1;
    // ... and through Better Auth's own adapter, inside its transaction.
    const viaCtx = !!(await ctx?.context?.internalAdapter?.findUserById(id));
    seen.push({ userId: id, userVisibleFromAnotherConnection: visible, userVisibleThroughHookContext: viaCtx });
    const how = refuseNext ?? refuse.get(id);
    if (how === "false") return false;
    if (how === "api") throw new APIError("FORBIDDEN", { message: "refused by the link", code: "LINK_REFUSED" });
    if (how === "throw") throw new Error("link failed");
    return undefined;
  };
  const P = app({ name: "t6", port: 56601, cacheMaxAge: 300, beforeSessionCreate: hook });
  const rows: Record<string, unknown>[] = [];
  // Allowed: sign-up makes a user and a session.
  const ok = mail("t6-ok");
  const up = await new Browser(P).signUp(ok, PW);
  rows.push({ case: "allowed sign-up", status: up.status, users: (await userId(ok)).length, sessions: await sessionsOf(ok), hookSawNewUser: seen.at(-1)?.userVisibleFromAnotherConnection, viaHookContext: seen.at(-1)?.userVisibleThroughHookContext });
  // Allowed sign-in of a user who exists.
  const b1 = new Browser(P);
  const si = await b1.signIn(ok, PW);
  rows.push({ case: "allowed sign-in", status: si.status, sessions: await sessionsOf(ok), hookSawNewUser: seen.at(-1)?.userVisibleFromAnotherConnection });
  // Each way of refusing, on sign-in.
  for (const how of ["false", "api", "throw"] as const) {
    const e = mail("t6-ref");
    await new Browser(P).signUp(e, PW); // made while allowed
    await superSql(`delete from better_auth.session where "userId" in (select id from better_auth."user" where email = $1)`, [e]);
    refuse.set((await userId(e))[0], how);
    const b = new Browser(P);
    const r = await b.signIn(e, PW);
    const s = await b.session(true);
    rows.push({ case: `sign-in, hook ${how === "false" ? "returns false" : how === "api" ? "throws APIError" : "throws Error"}`, status: r.status, code: r.json?.code ?? null, cookiesSet: b.jar.size, sessionAfter: s.json === null ? "none" : "SESSION", users: 1, sessions: await sessionsOf(e) });
  }
  // Each way of refusing, on sign-up: is the user row left behind?
  for (const how of ["false", "api", "throw"] as const) {
    const e = mail("t6-up");
    refuseNext = how;
    const b = new Browser(P);
    const r = await b.signUp(e, PW);
    refuseNext = null;
    rows.push({ case: `sign-up, hook ${how === "false" ? "returns false" : how === "api" ? "throws APIError" : "throws Error"}`, status: r.status, code: r.json?.code ?? null, cookiesSet: b.jar.size, users: (await userId(e)).length, sessions: await sessionsOf(e) });
  }
  console.table(rows);
  out.T6 = { rows, hookCalls: seen.length, newUserVisibleToAnotherConnectionAtSignUp: seen[0]?.userVisibleFromAnotherConnection, newUserVisibleThroughHookContextAtSignUp: seen[0]?.userVisibleThroughHookContext };
  const refused = rows.slice(2);
  verdict.T6 =
    rows[0].status === 200 && rows[0].sessions === 1 && rows[1].status === 200 &&
    refused.every((x) => Number(x.status) >= 400 && x.sessions === 0 && x.sessionAfter !== "SESSION");
}

// ---------- T7: one app's secret changed signs out that app's users only ----------
async function t7() {
  const p = pool();
  const P = app({ name: "platform", port: 56602, cacheMaxAge: 300, db: p });
  const M = app({ name: "moto", port: 56603, cacheMaxAge: 300, db: p });
  const e = mail("t7");
  const bp = new Browser(P);
  await bp.signUp(e, PW);
  const bm = new Browser(M);
  await bm.signIn(e, PW);
  const before = { p: (await bp.session()).json?.user?.id ?? null, m: (await bm.session()).json?.user?.id ?? null };
  // The platform's secret changes (a new instance, as after a redeploy).
  const P2 = app({ name: "platform", port: 56602, cacheMaxAge: 300, db: p });
  const bp2 = new Browser(P2);
  bp2.jar = new Map(bp.jar);
  const afterP = { cached: (await bp2.session()).json, fresh: null as unknown };
  bp2.jar = new Map(bp.jar);
  afterP.fresh = (await bp2.session(true)).json;
  const afterM = { cached: (await bm.session()).json?.user?.id ?? null, fresh: (await bm.session(true)).json?.user?.id ?? null };
  const rowsLeft = await sessionsOf(e);
  const again = new Browser(P2);
  const re = await again.signIn(e, PW);
  const reS = (await again.session()).json?.user?.id ?? null;
  // A Moto Mangos cookie renamed to the platform's name, on the platform (each secret its own).
  const cross = new Browser(P);
  for (const [k, v] of bm.jar) cross.jar.set(k.replace(/^moto/, "platform"), v);
  const crossS = (await cross.session(true)).json;
  const r = {
    sameUserInBoth: before.p !== null && before.p === before.m,
    platformOldCookieAfterChange: { cached: afterP.cached === null ? "refused" : "ACCEPTED", fresh: afterP.fresh === null ? "refused" : "ACCEPTED" },
    motoAfterPlatformChange: { cached: afterM.cached === before.m ? "accepted" : "REFUSED", fresh: afterM.fresh === before.m ? "accepted" : "REFUSED" },
    sessionRowsLeftInDb: rowsLeft,
    platformSignInAgain: { status: re.status, sameUser: reS === before.p },
    motoCookieOnPlatform: crossS === null ? "refused" : "ACCEPTED",
  };
  console.log("T7", JSON.stringify(r, null, 1));
  out.T7 = r;
  verdict.T7 =
    r.sameUserInBoth && afterP.cached === null && afterP.fresh === null &&
    afterM.cached === before.m && afterM.fresh === before.m && re.status === 200 && r.platformSignInAgain.sameUser;
  await p.end();
}

// ---------- T4 (local half): two instances, one set of tables, at once ----------
async function t4() {
  const pp = pool();
  const pm = pool();
  const P = app({ name: "platform", port: 56604, cacheMaxAge: 300, db: pp });
  const M = app({ name: "moto", port: 56605, cacheMaxAge: 300, db: pm });
  // 100 different people, half on each app, all at once.
  const people = Array.from({ length: 100 }, (_, i) => ({ e: mail(`t4-${i}`), a: i % 2 ? M : P }));
  const res = await Promise.all(people.map((x) => new Browser(x.a).signUp(x.e, PW)));
  const distinct = {
    sent: people.length,
    ok: res.filter((r) => r.status === 200).length,
    users: await count("user", `email like 't4-%'`),
    accounts: await count("account", `"userId" in (select id from better_auth."user" where email like 't4-%')`),
  };
  // The same person on both apps in the same instant, 30 times.
  const races: { p: number; m: number; pCode: unknown; mCode: unknown; users: number }[] = [];
  for (let i = 0; i < 30; i++) {
    const e = mail("t4-same");
    const [rp, rm] = await Promise.all([new Browser(P).signUp(e, PW), new Browser(M).signUp(e, PW)]);
    races.push({ p: rp.status, m: rm.status, pCode: rp.json?.code ?? null, mCode: rm.json?.code ?? null, users: (await userId(e)).length });
  }
  const outcomes: Record<string, number> = {};
  for (const r of races) {
    const k = `${r.p}/${r.m} ${r.pCode ?? ""}/${r.mCode ?? ""} users=${r.users}`;
    outcomes[k] = (outcomes[k] ?? 0) + 1;
  }
  // Signed up on one, signs in on the other: one user.
  const e = mail("t4-cross");
  const up = await new Browser(P).signUp(e, PW);
  const bm = new Browser(M);
  const si = await bm.signIn(e, PW);
  const cross = { signUpOnPlatform: up.status, signInOnMoto: si.status, sameId: up.json?.user?.id === si.json?.user?.id && !!up.json?.user?.id };
  const uniqueEmail = await superSql(`
    select conname from pg_constraint where conrelid = 'better_auth."user"'::regclass and contype = 'u'
    union all select indexname from pg_indexes where schemaname = 'better_auth' and tablename = 'user' and indexdef ilike '%unique%'`);
  const r = { distinct, sameEmailRaces: outcomes, cross, uniqueOnEmail: uniqueEmail.map((x) => Object.values(x)[0]) };
  console.log("T4 local", JSON.stringify(r, null, 1));
  out.T4local = r;
  verdict.T4local =
    distinct.ok === 100 && distinct.users === 100 && distinct.accounts === 100 &&
    races.every((x) => x.users === 1 && [x.p, x.m].filter((s) => s === 200).length === 1) && cross.sameId;
  await pp.end();
  await pm.end();
}

// ---------- T8: cookie cache at 5 minutes ----------
async function t8() {
  const P = app({ name: "t8", port: 56606, cacheMaxAge: 300 });
  const e = mail("t8");
  const b = new Browser(P);
  await b.signUp(e, PW);
  const t0 = Date.now();
  const first = (await b.session()).json?.user?.id ?? null;
  // The session is deleted ("sign everyone out" / disable).
  await superSql(`delete from better_auth.session where "userId" in (select id from better_auth."user" where email = $1)`, [e]);
  const deletedAt = Date.now();
  const freshB = new Browser(P);
  freshB.jar = new Map(b.jar);
  const fresh = (await freshB.session(true)).json;
  const timeline: { s: number; cached: string }[] = [];
  let refusedAt: number | null = null;
  while (Date.now() - t0 < 330_000) {
    const r = (await b.session()).json;
    const s = Math.round((Date.now() - t0) / 1000);
    timeline.push({ s, cached: r ? "served" : "refused" });
    if (!r) {
      refusedAt = s;
      break;
    }
    await sleep(Date.now() - t0 > 285_000 ? 2_000 : 30_000);
  }
  const r = {
    signedIn: !!first,
    deletedAfterMs: deletedAt - t0,
    freshCallAfterDelete: fresh === null ? "refused at once" : "SERVED",
    cachedServedUntilS: timeline.filter((x) => x.cached === "served").at(-1)?.s ?? null,
    cachedRefusedAtS: refusedAt,
    timeline,
  };
  console.log("T8", JSON.stringify(r, null, 1));
  out.T8 = r;
  verdict.T8 = r.signedIn && fresh === null && refusedAt !== null && refusedAt >= 295 && refusedAt <= 320;
}

await resetAuthSchema();
await t6();
await t7();
await t4();
if (!process.argv.includes("--no-t8")) await t8();
out.verdict = verdict;
console.log("verdict", verdict);
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
const file = process.argv.includes("--no-t8") ? "local-auth-quick.json" : "local-auth.json";
writeFileSync(join(import.meta.dirname, "results", file), JSON.stringify(out, null, 2) + "\n");
process.exit(Object.values(verdict).every(Boolean) ? 0 : 1);
