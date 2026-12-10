// Sets up the trials' Neon project, in the plan's order (§8a.2 row 2f):
//  1. the app database mango_trials, ICU en-US from template0 (with
//     lc_collate/lc_ctype en_US.UTF-8 tried first; what Neon accepts is recorded)
//  2. the throwaway site serves a JWKS of key A (draft deploy, alias "trials")
//  3. the Data API enabled on the empty database: external provider (our
//     JWKS address), no Neon Auth, no default grants
//  4. the bootstrap (packages/db/stack/bootstrap.sql), as on the local stack
//  5. trial_whoami() in public for every API role; the schema cache refreshed
// Writes results/neon-setup.json. Idempotent where it can be.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appSql, aliasBase, branch, deploySite, neonApi, readBack, sql, kidOf } from "./neon.mts";
import { APP_DB, safe } from "./neon-env.mts";

const out: Record<string, unknown> = { at: new Date().toISOString() };
const log = (k: string, v: unknown) => {
  out[k] = v;
  console.log(k, typeof v === "string" ? v : JSON.stringify(v));
};

// 1. The database.
const exists = (await sql("neondb", "select 1 from pg_database where datname = $1", [APP_DB])).length > 0;
if (!exists) {
  const tries = [
    `create database ${APP_DB} template template0 encoding 'UTF8' locale_provider icu icu_locale 'en-US' lc_collate 'en_US.UTF-8' lc_ctype 'en_US.UTF-8'`,
    `create database ${APP_DB} template template0 encoding 'UTF8' locale_provider icu icu_locale 'en-US'`,
  ];
  const attempts = [];
  for (const t of tries) {
    try {
      await sql("neondb", t);
      attempts.push({ statement: t, result: "ok" });
      break;
    } catch (e: any) {
      attempts.push({ statement: t, result: `refused: ${e.code ?? ""} ${safe(e.message)}` });
    }
  }
  log("createDatabase", attempts);
}
log(
  "databaseLocale",
  (await sql("neondb", "select datlocprovider, datcollate, datctype, datlocale, daticurules from pg_database where datname = $1", [APP_DB]))[0],
);
log("serverVersion", (await appSql("select current_setting('server_version') as v"))[0].v);
log("owner", (await appSql("select current_user as u"))[0].u);

// 2. The JWKS, key A only.
const base = await aliasBase();
deploySite({ kind: "keys", keys: ["A"] });
log("jwksReadBack", await readBack(base, [kidOf("A")]));
const jwksUrl = `${base}/.well-known/jwks.json`;
log("jwksUrl", jwksUrl);

// 3. The Data API on the empty database.
const b = await branch();
const current = await neonApi("GET", `/branches/${b}/data-api/${APP_DB}`);
if (current.status !== 200) {
  const tables = await appSql("select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not in ('pg_catalog','information_schema','pg_toast')");
  log("relationsBeforeEnable", tables[0].n);
  const r = await neonApi("POST", `/branches/${b}/data-api/${APP_DB}`, {
    auth_provider: "external",
    jwks_url: jwksUrl,
    provider_name: "mango-trials",
    add_default_grants: false,
  });
  log("enableDataApi", { status: r.status, keys: r.body && typeof r.body === "object" ? Object.keys(r.body) : safe(r.body) });
}
const jw = await neonApi("GET", "/jwks");
log("jwksEntries", { status: jw.status, entries: (jw.body?.jwks ?? []).map((j: any) => ({ id: j.id, url: j.jwks_url, provider: j.provider_name, branch: j.branch_id, aud: j.jwt_audience ?? null, roles: j.role_names })) });

// 4. The bootstrap, as on the local stack.
await appSql(readFileSync(join(import.meta.dirname, "../stack/bootstrap.sql"), "utf8"));
log("roles", await appSql(`select rolname, rolcanlogin, rolbypassrls from pg_roles where rolname in ('authenticator','authenticated','anonymous','anon','service_role','platform_server') order by 1`));

// 5. The probe and a refresh.
await appSql(`
  create or replace function public.trial_whoami() returns jsonb
  language sql volatile as $$
    select jsonb_build_object(
      'role', current_user,
      'sub', current_setting('request.jwt.claims', true)::jsonb ->> 'sub',
      'claims', current_setting('request.jwt.claims', true)::jsonb,
      'epoch', extract(epoch from clock_timestamp()))
  $$;
  revoke all on function public.trial_whoami() from public;
  grant execute on function public.trial_whoami() to anon, authenticated, service_role, platform_server;`);
const t = Date.now();
const refresh = await neonApi("PATCH", `/branches/${b}/data-api/${APP_DB}`, {});
log("refresh", { status: refresh.status, ms: Date.now() - t });
const settings = await neonApi("GET", `/branches/${b}/data-api/${APP_DB}`);
log("dataApiSettings", settings.body?.settings ?? null);

mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
writeFileSync(join(import.meta.dirname, "results/neon-setup.json"), safe(JSON.stringify(out, null, 2)).replace(/ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech/g, "<endpoint>") + "\n");
