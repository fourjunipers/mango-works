// Trials T4 (Google half) and T5 (LINE consent screen), neon-move-plan.md
// §8b.10. Two Better Auth instances ("platform" on 56611, "motomangos" on
// 56612) on one set of tables: schema better_auth in the throwaway Neon
// project's database ba_trials (the local Docker stack would not start on
// 11 Dec). Mark signs in himself in a browser; nothing here types a
// credential. Every sign-in is recorded in results/oauth.json with no email,
// name or provider account id: only ids Better Auth made and counts.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import pg from "pg";
import { need, ownerUrl, safe } from "./neon-env.mts";

const DB = "ba_trials";
const admin = new pg.Client({ connectionString: ownerUrl("mango_trials") });
await admin.connect();
const exists = (await admin.query("select 1 from pg_database where datname = $1", [DB])).rowCount;
if (!exists) await admin.query(`create database ${DB} template template0 encoding 'UTF8' locale_provider icu icu_locale 'en-US' lc_collate 'en_US.UTF-8' lc_ctype 'en_US.UTF-8'`);
await admin.end();
const setup = new pg.Client({ connectionString: ownerUrl(DB) });
await setup.connect();
if (process.argv.includes("--reset")) await setup.query("drop schema if exists better_auth cascade");
await setup.query("create schema if not exists better_auth");
await setup.end();
const pool = new pg.Pool({ connectionString: ownerUrl(DB), options: "-c search_path=better_auth", max: 5 });

function make(name: string, port: number) {
  const baseURL = `http://localhost:${port}`;
  return {
    name, port, baseURL,
    auth: betterAuth({
      appName: name, baseURL, secret: randomBytes(32).toString("base64url"), database: pool,
      socialProviders: {
        google: { clientId: need("GOOGLE_TRIALS_CLIENT_ID"), clientSecret: need("GOOGLE_TRIALS_CLIENT_SECRET") },
        line: {
          clientId: need("LINE_TRIALS_CHANNEL_ID"), clientSecret: need("LINE_TRIALS_CHANNEL_SECRET"),
          // A LINE user with no email (the channel has no email permission) gets a
          // placeholder built from LINE's sub, ending in .invalid; never shown.
          mapProfileToUser: (profile: any) => (profile.email ? {} : { email: `line-${profile.sub}@line.invalid` }),
        },
      },
      advanced: { database: { generateId: "uuid" }, cookiePrefix: name },
      logger: { disabled: true }, telemetry: { enabled: false },
    }),
  };
}
const apps = [make("platform", 56611), make("motomangos", 56612)];
{ const { runMigrations } = await getMigrations(apps[0].auth.options); await runMigrations(); }

import { existsSync, readFileSync } from "node:fs";
const results: any[] = existsSync(join(import.meta.dirname, "results/oauth.json")) ? JSON.parse(readFileSync(join(import.meta.dirname, "results/oauth.json"), "utf8")) : [];
const out = join(import.meta.dirname, "results/oauth.json");
const save = () => { mkdirSync(join(import.meta.dirname, "results"), { recursive: true }); writeFileSync(out, JSON.stringify(results, null, 2) + "\n"); };
const q = async (text: string, p: unknown[] = []) => (await pool.query(text, p)).rows;

for (const a of apps) {
  createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", a.baseURL);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      if (url.pathname.startsWith("/go/")) {
        const provider = url.pathname.slice(4);
        const bot = url.searchParams.get("bot");
        const body: any = { provider, callbackURL: `${a.baseURL}/` };
        const extra: Record<string, string> = {};
        if (provider === "line") extra.prompt = "consent"; // LINE shows its consent screen every time
        if (bot) extra.bot_prompt = bot;
        if (Object.keys(extra).length) body.additionalParams = extra;
        const r = await a.auth.handler(new Request(`${a.baseURL}/api/auth/sign-in/social`, { method: "POST", headers: { origin: a.baseURL, "content-type": "application/json", cookie: headers.get("cookie") ?? "" }, body: JSON.stringify(body) }));
        const j: any = await r.json();
        if (!j?.url) { results.push({ at: new Date().toISOString(), app: a.name, event: "authorize-refused", provider, status: r.status, code: j?.code ?? null }); save(); res.statusCode = r.status; return res.end(`refused: ${r.status} ${j?.code ?? ""}`); }
        const auth = new URL(j.url);
        results.push({ at: new Date().toISOString(), app: a.name, event: "authorize", provider, host: auth.host, prompt: auth.searchParams.get("prompt"), bot_prompt: auth.searchParams.get("bot_prompt"), scope: auth.searchParams.get("scope") });
        save();
        res.statusCode = 302;
        res.setHeader("set-cookie", r.headers.getSetCookie());
        res.setHeader("location", j.url);
        return res.end();
      }
      if (url.pathname.startsWith("/api/auth")) {
        const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
        const r = await a.auth.handler(new Request(url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
        if (url.pathname.includes("/callback/")) results.push({ at: new Date().toISOString(), app: a.name, event: "callback", provider: url.pathname.split("/").pop(), status: r.status, error: url.searchParams.get("error"), friendship_status_changed: url.searchParams.get("friendship_status_changed") }), save();
        res.statusCode = r.status;
        r.headers.forEach((v, k) => { if (k !== "set-cookie") res.setHeader(k, v); });
        res.setHeader("set-cookie", r.headers.getSetCookie());
        return res.end(Buffer.from(await r.arrayBuffer()));
      }
      const s: any = await a.auth.api.getSession({ headers });
      let info: any = { signedIn: false };
      if (s?.user) {
        const accounts = await q(`select "providerId" from account where "userId" = $1 order by "providerId"`, [s.user.id]);
        const sameEmail = s.user.email ? Number((await q(`select count(*) n from "user" where lower(email) = lower($1)`, [s.user.email]))[0].n) : null;
        info = { signedIn: true, userId: s.user.id, emailPresent: !!s.user.email, emailPlaceholder: String(s.user.email ?? "").endsWith(".invalid"), emailVerified: s.user.emailVerified, accounts: accounts.map((x: any) => x.providerId), usersWithThisEmail: sameEmail, usersTotal: Number((await q(`select count(*) n from "user"`))[0].n), accountsTotal: Number((await q(`select count(*) n from account`))[0].n) };
        const last = results.filter((r) => r.event === "session" && r.app === a.name).pop();
        if (!last || last.userId !== info.userId || last.accounts.join() !== info.accounts.join()) { results.push({ at: new Date().toISOString(), app: a.name, event: "session", ...info }); save(); }
      }
      const other = apps.find((x) => x !== a)!;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><title>${a.name} trial</title><body style="font:16px system-ui;max-width:640px;margin:2em auto">
<h1>${a.name} (port ${a.port})</h1><pre>${JSON.stringify(info, null, 1)}</pre>
<p><a href="/go/google">Sign in with Google</a></p>
<p><a href="/go/line?bot=aggressive">Sign in with LINE (bot_prompt=aggressive)</a></p>
<p><a href="/go/line?bot=normal">Sign in with LINE (bot_prompt=normal)</a></p>
<p><a href="/go/line">Sign in with LINE (no bot_prompt)</a></p>
<p><a href="/api/auth/sign-out" onclick="fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(()=>location.href='/');return false">Sign out</a></p>
<p>Other app: <a href="${other.baseURL}/">${other.name}</a></p></body>`);
    } catch (e) {
      res.statusCode = 500; res.end(safe((e as Error).message).slice(0, 200));
    }
  }).listen(a.port, () => console.log(`${a.name} on ${a.baseURL}`));
}
