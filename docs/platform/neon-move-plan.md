# Neon move: assessment and plan

**Status: decided by Mark, 19 Nov 2026. The spike is done and Mark decided Go on 23 Nov 2026** (§7.1; results in [`neon-spike.md`](neon-spike.md)). The spike's 18 findings are folded into §7 (where each went: §7.0). §1 to §6 are kept as written, with a short note where the spike proved them wrong.

This document holds the assessment (§1 to §6, written before the decision and kept as written), Mark's decisions (below), and the staged plan (§7). It was written from `main` at `d458717` and the Phase 3 draft on `platform/phase-3-plan-draft`. No code, migration, test or database was touched. Nothing was run against staging or live.

Every price and limit below was read on the vendor's own page on **19 Nov 2026** and is cited in §9. Prices change: check the page again before acting on a number. Where the vendor's pages disagree or a point could not be confirmed, the text says so.

## Summary

1. **Mango Works moves fully to Neon after Phase 3, before 3M and before BSR goes live.** Neon for Postgres, the Neon Data API for the calls, Better Auth in the apps for sign-in, pg_cron for the jobs. Never a part move that keeps Supabase Auth.
2. **A spike comes first, as its own stage, with a go or no-go for Mark** (§7.1). The move goes ahead only if the spike shows no meaningful performance loss on live. **Done: Go (Mark, 23 Nov 2026).** Neon was faster than Supabase on every call measured; the surprises were in the access model's plumbing and `.single()`, and they make stage 2 larger.
3. **Live is always on, in Singapore, with no scale-to-zero.** Staging and trial projects may scale to zero; Mark accepts a short cold start there.

The assessment had recommended staying (§6). Its cost and risk findings stand and are the reason the spike is a gate and every stage has a rollback: the move costs about 12 to 15 PRs, saves roughly nothing a month at production sizes, and its riskiest parts are sign-in, the access model and the path every booking takes.

## Decisions made, 19 Nov 2026

| # | Decision | Notes |
| --- | --- | --- |
| 1 | **Move fully to Neon in the planned slot**: after Phase 3, before 3M, before BSR goes live. Never a part move | Build order becomes 0 → 1a → 2 → 3 → Neon move → 3M → 1b → 4 onward |
| 2 | **Spike first, its own stage, go or no-go for Mark** | What it must measure and settle: §7.1. No meaningful performance loss on live, or the move stops. **Done; Go, 23 Nov 2026** |
| 3 | **Trial projects go in a Neon Free organisation, from now** | A paid organisation for any that grows; a project transfers with its connection string unchanged |
| 4 | **Live: Neon Launch, always on, Singapore** (`aws-ap-southeast-1`). No scale-to-zero on live | Launch is the cheapest plan that can switch scale-to-zero off. About $19 a month at the smallest size, 0.25 CU (§5) |
| 5 | **Staging: a Neon Free project that may scale to zero** | What that means for the hold sweep and for testing: §7.3 |
| 6 | **Calls: the Neon Data API, subject to the spike** | Fallback if it fails: §7.2. **The spike passed it** (rows 1 and 5), so the fallback is not needed |
| 7 | **Sign-in: Better Auth, run in the apps** | LINE and Google proved in the spike (row 6, 23 Nov 2026) |
| 8 | **Scheduler: pg_cron on the always-on compute** | Live only; staging has no schedule (§7.3). Proven by spike row 7 (1,440 runs in 1,440 minutes) |
| 9 | **Migration tool: decided after the spike** | The lean is a small SQL-file runner (a new dependency, so it needs asking). Whatever it is, every run on Neon ends with a Data API schema-cache refresh (§7.5 stage 2). Still open: §8 |
| 10 | **Phase 3 adds our own "who is calling" functions from stage 1** | Already sent to the Phase 3 plan (`app_uid()`, `app_role()`, phase-3-plan §3.11). They are the only places `auth.uid()` and `auth.role()` are read. **On Neon their bodies read `request.jwt.claims`** (spike point 2): `auth.uid()` does not work there for us |
| 11 | **A "do not start using" list in root CLAUDE.md** | Added with this document |
| 12 | **Point-in-time recovery: Neon's restore window on live** | What it covers: §7.4 |
| 13 | **The line for "no meaningful performance loss": 10% or 20 ms on median and 95th percentile, whichever is larger** | Spike row 1, §7.1 |
| 14 | **The spike may read and write a throwaway shop on staging, and must remove it afterwards** | §7.1 |
| 15 | **Staff 2FA is built after the move, on Better Auth** | Noted against Phase 11 in SPEC. Supabase's MFA is on the "do not start using" list |
| 16 | **Keep the rule that queries use only `.from()`, `.rpc()` and `.schema()`** | Root CLAUDE.md, first rule |
| 17 | **Netlify Pro is not taken now.** It is a final step of the build, just before go-live: upgrade to Pro and move the functions to Singapore | Stage 11, §7.8. The spike measures from today's function region, US East |

## Decisions made, 7 Dec 2026

Mark's decisions on the Fable design review of §8a (PR 147, at `faa335b`; the review agreed with changes on points 11, 7, 4 and 1, and agreed on 9). Each is written into the section named.

| # | Decision | Where |
| --- | --- | --- |
| D1 | **Live is brought up to `main`, 2a and 2b included, by the normal push at least two weeks before the cutover, and only on Mark's word "publish".** This amends "live untouched until the cutover" | §8a limits, point 11, §7.6 "Before the day" |
| D2 | **The users table is `platform.users`**, owned by the platform, with no grant to any API role | §8a point 4 |
| D3 | **The link to our users row runs in Better Auth's session-create before-hook and refuses the session if it fails.** The lazy repair stays as a backstop | §8a point 4 |
| D4 | **A user with history is disabled, never deleted.** If a person asks for their data to be deleted, their personal details are wiped and the row stays. Better Auth's `deleteUser` stays off | §8a point 4 |
| D5 | **The revoke of the price-writing functions from `authenticated` is Neon-only. All 14 are included (13 when decided; `change_late_charge` joined with charge rules CR3b, 7 Dec 2026), the 5 proposed ones and CR3b's too.** The payment functions stay on the user's own token | §8 price trust, §8a point 7 |
| D6 | **Yes to `pg` as a dependency and to our own database image built in CI** | §8a points 1, 9 |
| D7 | **Every stage 2 PR is an Opus build plus an independent Fable review, 2b and 2d included** | §7.5 stage 2, §8a.2 |
| — | **Point 11 (d), converge Supabase first, is decided** | §8a point 11 |

## Decisions made, 10 Dec 2026

Mark's answers to §8b.8: **yes to K1 to K15, as recommended.** One key we own per environment and one signer in `packages/db` (points 5, 10 and 12), the service path (point 7 a and c), where the key lives and how it rotates, `better-auth` as a dependency of `@mango/db`, and stage 4 in eight Opus-built steps with named Fable reviews. The table is in §8b.8.

## Decisions made, 11 Dec 2026

Mark's decision after trial T2 of step 4.0 (§8b.10, results): Neon refuses every key from a JWKS address whose read fails or redirects, and drops a removed key only when the set moves to a new address.

| # | Decision | Where |
| --- | --- | --- |
| K7, amended | **Both apps serve the same public key set at a versioned path, as a static file written at build time from the environment variable (no function serves it), and both addresses are registered with Neon for each environment.** A flood of unknown-`kid` tokens then costs no function call, and the route has no code to fail. Both routes are trust-root routes: both get the Fable review in step 4.1 | §8b.7, §8b.8, §8b.9 |
| K9, steps | **The schedule stays; the steps change.** A key is removed by serving the set at a new path on both sites, registering both new addresses with Neon and then deleting the old entries; never by a refresh | §8b.7 |
| P1 | **PUBLIC loses USAGE on schema `public` on the new stack** (Mark, 11 Dec 2026, during step 4.2), in step 4.2's Neon-only step, so Better Auth's login role, Neon's `anonymous` (a token with no role) and any role with no grant of its own reach nothing in `public`. Every role that loses it is listed with whether it needs it; a role that needs it gets an explicit grant by name and no more than it reached; Better Auth's login role's search path is its own schema | §8a point 7 (beside the 14), §8b.9 row 4.2 |

## 1. What depends on Supabase today

Counted on `main` by search (migrations: `supabase/migrations`, 66 files; code: `apps/` and `packages/`, tests included).

| # | Dependency | What is in the repo | Size |
| --- | --- | --- | --- |
| 1 | **Data API (PostgREST through supabase-js)** | `.from()`: 874 in the platform app, 236 in the marketplace, 8 in packages. `.rpc()`: 351 and 42. `.schema()`: 37. Exposed schemas `public`, `graphql_public`, `platform`; `max_rows = 1000` | **About 1,510 call sites** |
| 2 | **Client factories** | `packages/db/src`: `server.ts`, `platform-server.ts`, `client.ts`, `public.ts`, `admin.ts` (`@supabase/ssr`, `@supabase/supabase-js`). 12 more files import `@supabase/*` themselves (listed in `docs/PROGRESS.md`, "What does not follow the four rules yet"); ESLint refuses any new one | 5 + 12 files |
| 3 | **Auth, in the apps** | `signInWithPassword` 3, `signInWithOtp` 2, `signInWithOAuth` 2, `verifyOtp` 3, `exchangeCodeForSession` 4, `getClaims` 4, `signOut` 2; admin: `createUser` 2, `deleteUser` 3, `generateLink` 1, `customProviders` 2. Session cookies refreshed in each app's `proxy.ts`. No single sign-in helper yet (rule 3) | About 28 calls |
| 4 | **Auth, sign-in methods** | Email and password, email link (token hash checked at `/auth/confirm`, custom template `supabase/templates/magic-link.html`), Google, **LINE as a Supabase custom OAuth2 provider `custom:line`** (not OIDC: LINE signs its ID tokens with HS256; `scripts/create-line-provider.mjs` in both apps) | 4 methods |
| 5 | **Auth, the send-email hook** | Named in SPEC ("each app sends its own branded sign-in emails through Supabase's send-email hook and Resend"). **Nothing for it is in the repo**: it is set in the hosted project's dashboard, which I did not look at | Dashboard only |
| 6 | **Auth, in SQL** | `auth.uid()` 55 times in 23 migrations: the four helpers (`my_tenant_ids`, `is_member`, `has_role`, `my_role`), the audit function, column defaults (`created_by uuid default auth.uid()`), and about 9 policies directly. `auth.role()` 16 times, in the booking functions ("is the caller the service role?"). `auth.users`: 7 foreign keys, 2 triggers (new user makes a profile; email change), 2 joins | 71 calls, 11 references |
| 7 | **Roles** | `anon` 207, `authenticated` 382, `service_role` 91 mentions in grants, revokes and policies. 141 policies. 153 `security definer` functions (230 `set search_path = ''`). 3 `alter default privileges for role postgres` | In 47 of 66 migrations |
| 8 | **Storage** | Three public photo buckets (`shop-photos`, `model-photos`, `catalog-photos`) made by inserting into `storage.buckets`; 6 policies on `storage.objects` that use `storage.foldername()`. Called from 4 marketplace files. The platform stores no file yet; Phase 4 adds private documents | 2 migrations, 4 files |
| 9 | **pg_cron** | Two jobs: `platform-release-expired-holds` every minute; `platform-renewal-notifications` hourly at :07. Both are created only `if exists (... pg_available_extensions ... 'pg_cron')`, and both comments say nothing breaks without them. Phase 3 adds three more jobs | 2 jobs, 3 planned |
| 10 | **Netlify scheduled functions** | `supabase-keep-alive.mts` (daily; exists only because Free projects pause) and `refresh-stations.mts` (monthly) | 2 |
| 11 | **Extensions** | `postgis` and `btree_gist` in schema `extensions` (570 `extensions.` references, almost all PostGIS types and functions); `pg_cron` in `pg_catalog`; `extensions.digest` and `gen_random_bytes` (pgcrypto, already present on Supabase) | 4 |
| 12 | **Generated types** | `supabase gen types typescript --local --schema public,graphql_public,platform` writes `packages/db/src/database.types.ts` | 1 script |
| 13 | **Migration workflow** | Supabase CLI: `supabase start` locally and in CI, `supabase db push` to staging with `STAGING_DB_URL`; migration history in `supabase_migrations.schema_migrations` | CLI |
| 14 | **Local stack for tests** | CI runs `supabase start -x studio,imgproxy,edge-runtime,logflare,vector,realtime,storage-api,postgres-meta,supavisor`, so the tests need **Postgres, PostgREST, GoTrue and Kong**. 29 database test files (21 platform, 8 marketplace). 14 platform files also run `docker exec … psql` in the container `supabase_db_<project_id>` (`sql`, `sqlAs`, `sqlBackground` in `tests/db/helpers.ts`). The **gate helper** (advisory-lock class 27262, `pg_stat_activity`) is on `platform/phase-2-stage-10-review-followups`, not on `main` yet | 29 files |
| 15 | **Limits Supabase sets for us** | The API's 8-second statement timeout that the 6-second `lock_timeout` rule in CLAUDE.md is built against | 1 rule |
| 16 | **Not used at all** | Realtime, Edge Functions, `pg_net`, Vault, GraphQL, anonymous sign-in, MFA, phone sign-in | 0 |

Two things make the picture better than the counts suggest. Everything in rows 6, 7, 9 and 11 is **plain Postgres** once three roles and a handful of functions exist. And the platform app never uses the service-role key at run time (`apps/platform/.env.example`); only the marketplace's admin pages and two platform library files do.

## 2. What Neon offers for each, or what replaces it

Effort is in PRs of the size this repo makes. Risk is to bookings, money or sign-in.

> **Spike, 23 to 24 Nov 2026:** a role made in SQL can have BYPASSRLS (row 3); the Data API does **not** apply a role's timeout and Neon's roles cannot be altered (row 4); transaction advisory locks work through the pooler; type generation works with today's tool against a Neon address. Details in §7.0 and [`neon-spike.md`](neon-spike.md).

| Dependency | Neon today (19 Nov 2026) | Replacement if not Neon's | Effort | Risk |
| --- | --- | --- | --- | --- |
| Postgres itself | Postgres 14 to 18; Singapore (`aws-ap-southeast-1`), nothing nearer Bangkok. No real superuser: `neon_superuser` has CREATEROLE, BYPASSRLS, no more | None needed | Low | Low |
| Extensions | `postgis` 3.5.7 on Postgres 17, `btree_gist`, `pgcrypto`, `pg_cron` 1.6, `pgtap` all supported. **Not there: `pg_net`, `http`, `pgmq`, Vault** | We use none of the missing ones. Phase 3's sender is app-side already | Low | Low |
| Data API | **Neon Data API, "fully compatible with PostgREST"**, with a client `createClient` from `@neon/neon-js/supabase` that keeps `.from().select()` and `.rpc()`. Checks a JWT against any JWKS address ("Other Provider"). Its changelog of 18 Sep 2026 lists it as generally available; an older blog post still says beta; some pages name the package `@neondatabase/neon-js` | Or rewrite 1,510 calls as SQL through a driver: not realistic | **Medium with the Data API; very high without** | **Medium**: young product, and the booking path runs through it |
| Auth | **Neon Auth = managed Better Auth**, generally available, users in a `neon_auth` schema in our database, 60,000 monthly users free. **No LINE, no generic OAuth, no plugins, no custom hooks.** Its own guide says Supabase password users cannot be moved | **Better Auth, run inside the two apps** (MIT, free): LINE built in, users in our Postgres, a Supabase guide that keeps bcrypt passwords. Clerk as the hosted fallback (LINE built in, 50,000 users free, users live at Clerk) | **High** (3 to 4 PRs) | **High**: we would own session security, password reset, account linking and the LINE quirk |
| Send-email hook | Neon Auth has blocking webhooks only | Better Auth calls our own function to send; Resend stays | Low | Low |
| Roles and grants | `CREATE ROLE … NOLOGIN` works. The Data API makes its own `authenticator`, `authenticated` and **`anonymous`** (not `anon`). Roles made in SQL get only basic rights. Whether a SQL-made role can be given BYPASSRLS (our `service_role`): **not confirmed** | A bootstrap script that makes `anon`, `authenticated`, `service_role` before the first migration | Medium | **High** if wrong: this is the whole access model |
| Storage | Neon's region page lists an "Object Storage" product; I did not assess it | **Cloudflare R2**: 10 GB and free egress in the free tier, then $0.015 per GB a month. Public photos on a custom domain; private documents by presigned address (presigned addresses do not work on a custom domain). Location is an `apac` hint only | Medium (1 to 2 PRs, plus copying files) | Low for photos. Medium for Phase 4 documents: the six storage policies become server-side checks |
| pg_cron | Supported, but **"runs only while the compute is active"**; set up through the compute API (`cron.database_name`) and a restart. Free cannot switch scale-to-zero off; Launch can | Netlify scheduled function calling the same SQL function (30-second limit); or QStash at about $0.43 a month for a minute's schedule | Low | Low: every job is written to be safe when it does not run |
| Pooler | PgBouncer, transaction mode. Session `SET`, `LISTEN`, session advisory locks do not work through it; `SET LOCAL` does. Transaction advisory locks (all 22 of ours are `pg_advisory_xact_lock`) are not mentioned on Neon's page; standard PgBouncer behaviour says they are fine | Use the direct connection for migrations | Low | Low, to be proved in the spike |
| Timeouts | Not documented: whether the Data API applies a role's `statement_timeout` after it switches role, and whether `alter function … set lock_timeout` is honoured | Set them ourselves and test | Low | **Medium**: the lock-order rules assume 6 s under 8 s |
| Generated types | Nothing of Neon's own found | Keep `supabase gen types` against the local database by address; not promised for plain Postgres | Low | Low |
| Migrations | No CLI of Neon's own; it points to Drizzle, Prisma, Flyway, dbmate and others | A small SQL-file runner, or the Supabase CLI with `--remote=<address>` (documented for self-hosted Supabase only; `--db-url` goes away in CLI v4) | Medium | Medium: history table and the "never edit an applied migration" rule |
| Local stack | "Neon Local" is a proxy to a cloud branch, not a local database | Plain Postgres 17 in Docker with PostGIS and pg_cron, plus the PostgREST image (§4) | Medium (2 to 3 PRs) | Medium |
| Backups | Instant restore: 6 hours on Free, up to 7 days on Launch, 30 on Scale, **$0.20 per GB a month** | n/a | None | Lower than today |
| Uptime promise | 99.95%, **Scale plan only** | n/a | n/a | n/a |

Other hosts were looked at briefly (PlanetScale Postgres, Aiven, Nile, Fly, Crunchy, Xata, Prisma, Railway, Aurora). None clearly beats both Supabase and Neon for this project, and none gives back the data API or Auth. They are not considered further.

## 3. The RLS question

### 3.1 What the policies need

A policy here never knows a user by itself. It asks, through the helpers, two things that Supabase supplies on every request:

1. **The database role** the statement runs as: `anon`, `authenticated` or `service_role`. PostgREST connects as `authenticator` and runs `set local role <the token's role claim>`.
2. **The claims**: PostgREST puts the token's contents in the transaction setting `request.jwt.claims`. `auth.uid()` reads `sub` from it; `auth.role()` reads `role`.

So the policies keep working anywhere that sets those two things, inside a transaction, from a token it has checked. There are two ways to do that on Neon.

### 3.2 Way A: the Neon Data API (what I would choose)

It does what PostgREST does: checks the token against a JWKS address, connects as `authenticator`, switches to the role in the token's `role` claim, and exposes the claims. Its `pg_session_jwt` extension supplies `auth.uid()`, `auth.jwt()`, `auth.user_id()` and `auth.session()`.

> **Spike, 23 to 24 Nov 2026: three expectations here were wrong** (points 1, 5, 6 and 7 in §7.0). `pg_session_jwt` does not give us `auth.uid()`: Neon owns the `auth` schema once the Data API is on, and our functions read `request.jwt.claims` instead. A request with no token is refused (401), not run as `anonymous`. Role timeouts are not applied. And §3.3's `app_authenticator` cannot be built, because we may not grant Neon's `authenticated` role.

What does not line up, and must be settled in a spike before any promise is made:

- **The role for a caller with no token is `anonymous`, not `anon`.** 207 grants name `anon`. Either the bootstrap makes `anonymous` a member of `anon`, or we issue our own signed token with `role: anon` as Supabase does.
- **`auth.role()` is not in Neon's list.** Sixteen booking-function checks call it. We must supply it (see §6.3: our own functions, so nothing depends on anyone's `auth` schema).
- **The token must carry `role: authenticated`.** Whoever issues it (Better Auth's JWT plugin) must set that claim from a constant and never from anything a user can change. A token that says `service_role` is the master key.
- **The service path.** `createAdminClient()` works because Supabase gives a key whose role is `service_role`. On Neon we would sign a short-lived `service_role` token on the server, or use a direct connection as a role that bypasses RLS. Either way the signing key or that connection string is as dangerous as today's service-role key.
- **The 8-second statement timeout.** PostgREST applies a role's settings after switching role. Whether Neon's Data API does is not documented.

### 3.3 Way B: a direct connection from our own server

Documented by Neon for trusted servers. The exact pattern, per request:

```sql
begin;
set local role authenticated;                                  -- or anon
select set_config('request.jwt.claims', $1, true);             -- $1 = claims as JSON, a bound parameter
set local statement_timeout = '8s';
-- the request's statements
commit;
```

The connection logs in as its own role, for example `app_authenticator`: `LOGIN`, `NOINHERIT`, no BYPASSRLS, no rights of its own, a member of `anon` and `authenticated` only.

### 3.4 The pitfalls, either way

1. **Never connect the app as the owner.** `neondb_owner` bypasses RLS, and so does the owner of a table unless RLS is forced. The owner role is for migrations only.
2. **`true` (transaction-local) and `set local`, always inside `begin … commit`.** Through a transaction-mode pooler a session-level `SET` is either refused or, worse, stays on a connection the next request gets: one customer acting as another. Neon's HTTP driver runs only a single non-interactive batch, which is enough for "set, then query" but not for a conversation; use WebSockets for those.
3. **The claims come only from a session the server has just checked**, never from a header or body, and are passed as a bound parameter. (The tests' `sqlAs()` builds the string by hand; that is right for tests and wrong for an app.)
4. **`request.jwt.claims` is an ordinary setting: anyone who can run SQL as that role can set it.** Today nobody can run SQL of their own choosing, only call what PostgREST exposes. On Way B one SQL injection anywhere becomes "be any user of any shop". `pg_session_jwt` can check the token's signature inside the database when given the key, which closes this; without the key, Neon's page says the claims "can be modified by any database user".
5. **A caller with no claims must not look like a database job.** `audit` treats a missing `auth.role()` as the service role (`coalesce(auth.role(), 'service_role')`), because pg_cron and migrations have none. That is safe today because every outside caller has a role claim. It stays safe only if the login role has no rights of its own (point 3.3), so a request that forgot to set claims can do nothing at all.
6. **`security definer` functions run as their owner and bypass RLS**, as they do today. After a restore with `--no-owner` they belong to the Neon owner. The 153 of them keep their own caller checks; nothing changes, but the default-grants test must be rewritten for Neon's defaults (roles made in SQL start with almost nothing; `alter default privileges` covers only objects made by the role that ran it; there is no role called `postgres`).
7. **Role settings are read at login, not at `set role`.** `alter role authenticated set statement_timeout` does nothing for a connection that logged in as someone else. Set it per transaction.
8. **A signed token is good until it expires.** Signing out does not recall it. This is true on Supabase today (`getClaims()` checks locally); keep the lifetime short.

## 4. The test harness

Today a database test needs four parts of the Supabase stack: Postgres, PostgREST, GoTrue (to make users and sign them in) and Kong. The race tests add `docker exec … psql` sessions and, from stage 10, gates.

What would replace it after a move:

| Piece today | Replacement | Changes in the tests |
| --- | --- | --- |
| `supabase start` | **A Docker Compose file**: Postgres 17 with PostGIS and pg_cron (our own small image; no stock image has both), and the official PostgREST image. A bootstrap SQL file makes the three roles, the `extensions` schema and our "who is calling" functions before the first migration | None |
| GoTrue: `auth.admin.createUser` then `signInWithPassword` | **Insert a user row and sign a token in the test** with a local key that PostgREST trusts. No auth server in database tests; quicker than today | `createUser()` and `deleteUser()` in the two `helpers.ts` files, once each |
| `serviceClient()`, `anonClient()` | The same supabase-js-shaped client pointed at local PostgREST, with a `service_role` or `anon` token signed locally | The two factory functions |
| `sql()`, `sqlAs()`, `sqlBackground()` | **Unchanged in idea**: `docker exec … psql` into the Compose project's database container. Only `dbContainer()` changes its name lookup | One function |
| Gates | **Unchanged.** They are advisory locks and `pg_stat_activity`: plain Postgres | None |
| `default-grants.test.ts` | Rewritten: the rule "a new table grants nothing by default" has to be made true by our bootstrap, not by Supabase's defaults | One file |
| Sign-in itself | Tested where it lives: Better Auth's own tests in the apps and the Playwright suites | New tests |
| CI | Same job, `docker compose up` instead of `supabase start`; faster and lighter (Supabase recommends 7 GB of memory for its stack) | `ci.yml` |

What local Postgres cannot show is how Neon's pooler and Data API behave. So one more suite is needed: **a short smoke suite that runs against a Neon branch** (roles, timeouts, a booking race through the pooler, a held lock answering `try_again`), run by hand before the rehearsal and before the cutover, never in every PR.

If we stay, none of this is needed, and the harness as it is keeps working.

## 5. Cost at three sizes

US dollars a month. Assumptions are mine and are stated; change them and the sums change.

**Rates used.** Supabase: Free $0 (2 active projects per person across every organisation they own or administer, paused after a week idle, 500 MB, no backups); Pro $25 per organisation with $10 of compute credit; every further project at least about $10; compute Micro about $10, Small $15, Medium $60; disk 8 GB then $0.125 per GB; 100,000 monthly users, 100 GB of files; 7 days of daily backups; point-in-time recovery from about $100. Neon: Free $0 (100 projects, 100 compute-hours and 0.5 or 1 GB each: Neon's pages disagree; sleeps after 5 idle minutes, cannot be switched off); Launch $0.106 per compute-hour and $0.35 per GB, no minimum; Scale $0.222 per compute-hour, with the 99.95% promise; restore history $0.20 per GB. R2: 10 GB free, then $0.015 per GB. Better Auth: $0.

| Size | Supabase | Neon + Better Auth + R2 | Neon, keeping Supabase Auth |
| --- | --- | --- | --- |
| **Today** (no real users; live and staging) | **$0**. Uses both of Mark's free projects. Pauses after a week idle (hence the keep-alive function). No backups | **$0**. Two of 100 free projects. The minute sweep cannot run: any schedule shorter than the 5-minute sleep keeps the compute awake, 182 compute-hours against 100 free. Restore window 6 hours | $0 + $0, with the user table in a project that has no backups |
| **BSR live, Moto Mangos in Bangkok** (database under 2 GB, photos under 10 GB, a few thousand users) | **$25** (Micro included). Staging **+$10** inside the organisation, or $0 as a Free project elsewhere. **$25 to $35** | Launch, always on at 0.25 CU: 182.5 h × $0.106 = **$19**; averaging 0.5 CU: $39. Storage and history about $1. Staging on Free. **$20 to $40** | $25 (Pro, for the Auth project) + $20 to $40 = **$45 to $65** |
| **50 shops** (20 GB database, 50 GB of files with documents, under 100,000 users) | $25 + Small ($5 after credit) or Medium ($50 after credit), disk overage $1.50, staging $10. **$40 to $90**; with point-in-time recovery **$140 to $190** | Launch at 0.5 to 1 CU: $39 to $77; storage $7; history about $1; R2 under $1. **$50 to $90**, recovery included. On Scale for the uptime promise: **$90 to $170** | $25 + the middle column = **$75 to $115** or more |

What the table says:

- **At production sizes the two cost about the same.** The move does not pay for itself in money.
- **Neon is clearly better for many small projects**: 100 free against 2, no week-long-idle pause, and a paid organisation with no floor per project. This is Mark's "free organisation for trials, paid one for what grows", and it is real. On Supabase each grown project costs at least $10 a month on top of the $25, and moving one between organisations works but the free side stays capped at two.
- **Recovery to a point in time is far cheaper on Neon** ($0.20 per GB against about $100 a month).
- **Keeping Supabase Auth and moving only the database costs more than staying**, and keeps a second vendor in the sign-in path. It also breaks the seven foreign keys to `auth.users`, because the users would live in another database.
- **Neither gives an uptime promise on its cheap plan.** Neon sells one on Scale; Supabase only on Enterprise (not on Team at $599). I did not study either status page's history, so I make no claim about which has been more reliable.

## 6. The assessment's recommendation (before the decision)

**Kept as written. Mark decided otherwise on 19 Nov 2026** (the table under the Summary): the move goes ahead if the spike passes. Of this section, the trial projects on Neon (6.1, point 3) and both additions in 6.3 were taken up; 6.2 is what applies if the spike says no-go.

### 6.1 Stay, for this database, for now

1. **Do not move Mango Works between Phase 3 and 3M.** Twelve to fifteen PRs go to changing vendors instead of to 3M and BSR's go-live, and the riskiest of them (sign-in, the access model, the path every booking takes) are the ones this repo has spent most care on. The monthly saving is about nil.
2. **Do not move partly.** Keeping Supabase Auth with the database on Neon costs more, keeps both vendors, and splits users from the tables that point at them.
3. **Put the trial projects on Neon now.** A Free Neon organisation for the small projects, a paid one for any that grows (a project transfers with its connection string unchanged, to an organisation on the same plan or higher). This frees Supabase's two free slots for Mango Works live and staging.
4. **At BSR go-live, put Mango Works on Supabase Pro in its own organisation** ($25; staging either $10 more or kept Free). Remove the keep-alive function then, as its TODO says.

### 6.2 When to decide again

Not by date; by event. Reopen this when any one is true:

- Supabase changes its prices or limits so that Mango Works costs clearly more than the Neon column in §5.
- A paying shop asks for an uptime promise in writing.
- Supabase has an outage that costs BSR bookings, or two in a quarter that staff notice.
- Neon Auth gains LINE (or generic OAuth). That removes the hardest part of the move.
- The SaaS layer (Phase 11) is planned: the last cheap moment before many shops' staff have accounts.

A later move is dearer than one made now in one way only: real users are signed out once and BSR needs a short maintenance window. Passwords survive (bcrypt hashes move as they are, per Better Auth's own guide). That is a small price for waiting.

### 6.3 Do the four rules still fit?

Yes, all four, and they are cheap. Two additions would make a later move much smaller; both are worth doing even if the move never happens.

| Rule | Verdict |
| --- | --- |
| 1. All database access through `packages/db` | **Keep.** It is what lets the Data API replace PostgREST by changing five files. Its worth depends on a PostgREST-shaped API existing on the other side, which is now true |
| 2. File storage behind one module | **Keep.** Build the module when 3M touches the marketplace's four files, not before |
| 3. Sign-in through one helper, nothing Supabase-only | **Keep, and build the helper before Phase 4.** Note that LINE is set up through a Supabase admin call (`customProviders`); that is set-up, not run time, and is fine |
| 4. RLS through the `my_tenant_ids()`-style helpers | **Keep, and widen it** (below) |

**Addition A: our own "who is calling" functions, used by Phase 3 from stage 1.** Rule 4 covers policies. It does not cover the 16 `auth.role()` checks in the booking functions, the `default auth.uid()` columns, or the audit function, and Phase 3 is about to write many more of exactly these. Add two functions in `platform_private`, for example `caller_id()` and `caller_is_service()`, that are the only places `auth.uid()` and `auth.role()` are read. New code calls them; a later migration can re-point the existing calls. Then a move changes two function bodies. **This needs Mark's yes and an edit to the Phase 3 plan before stage 1 is built.**

**Addition B: a short "do not start using" list in CLAUDE.md.** New code does not use `pg_net`, Vault, Realtime, Edge Functions, GraphQL, policies on `storage.objects`, or new foreign keys to `auth.users` (point at `profiles` or a platform table instead). Database jobs only queue; whatever calls the outside world runs in the app. Phase 3's plan already works this way ("Jobs only queue; the sender is app-side").

## 7. The plan

**Order: Phase 3 → the move → 3M → 1b.** After Phase 3 the booking core has settled; before 3M and BSR's go-live there are no real bookings to freeze. 3M then builds `marketplace_api` once, on the final stack.

**`main` stays able to run on Supabase until the cutover.** Each stage adds the Neon side behind a server-side switch (which sign-in, which data path, which file store) and merges with the switch off. That is what gives every stage a rollback: turn the switch back, or revert one PR. While both sides exist, CI runs the database tests on both stacks.

### 7.0 What the spike changed (23 Nov 2026)

The spike's write-up lists 18 points the plan got wrong or did not foresee ([`neon-spike.md`](neon-spike.md), "What the plan got wrong, or did not foresee"). Each is folded in where it belongs; this table says where.

| # | Spike point, in short | Where it now is |
| --- | --- | --- |
| 1 | Neon's `auth` schema is closed to us once the Data API is on: no table or function of ours in it, no USAGE, `auth.uid()` returns null through the Data API, no `auth.role()` | Stage 0, stage 2 |
| 2 | The Data API sets `request.jwt.claims` as PostgREST does (undocumented by Neon); our "who is calling" functions read it. All 58 `auth.uid()` and 16 `auth.role()` calls point at our own functions in the baseline | Decision 10, stage 0, stage 2 |
| 3 | `auth.users` cannot exist on Neon: its 13 references (7 foreign keys, 2 triggers, joins) point at our own users table in the baseline | Stage 2, stage 4, cutover step 3 |
| 4 | Enable the Data API on the empty database, then load the schema | Stage 2, stage 8 |
| 5 | No token is refused (401), not run as `anonymous`; the signed-out path needs a signed `role: anon` token | Stage 5 |
| 6 | Role timeouts are not applied, and Neon's roles cannot be altered; the login role's 8 s applies to every request | Stage 5, runbook line |
| 7 | We cannot administer Neon's roles (no altering or granting `authenticated`); §3.3's `app_authenticator` cannot be built | Stage 2, §7.2 |
| 8 | pg_cron can only be created in the database `cron.database_name` names; the baseline drops the `create extension` | Stage 2, stage 7, §7.3 |
| 9 | `cron.database_name` is set only through Neon's API or CLI, then a compute restart | Stage 7, stage 8 |
| 10 | The Data API's schema cache does not refresh itself; `NOTIFY pgrst` does nothing. Every migration run ends with a refresh | Stage 2 (migration tool), stage 8, cutover |
| 11 | Exposed schemas and the extra search path set through Neon's API; the Console's schema list can be stale | Stage 2, stage 8 |
| 12 | No role called `postgres`. **Corrected 8 Dec 2026 (PR 2d):** the three `alter default privileges` for `service_role` in `platform` (20261110000100) stay in the baseline, written without `for role postgres`, so they bind to the role that loads it; every later run on that database must use the same owner role. The six in `public` (postgres's, left with only the owner's rights by 20261112000100, and `supabase_admin`'s) go. New tables and sequences get no grants by default; **new functions are executable by PUBLIC** (Postgres' own default), so every function still revokes it by name | Stage 2 |
| 13 | `.single()` returns HTTP 200 and no error for zero rows (`null`) or several (the first). 35 call sites in the apps | Stage 4a (new), stage 5 |
| 14 | Three migrations check function bodies by md5; the baseline is built from the final schema, not by replaying them | Stage 2 |
| 15 | Better Auth does not check LINE's ID token signature in the redirect flow; keep our own HS256 check | Stage 4 |
| 16 | A new Netlify site starts with team-login protection, which blocks Neon from reading the key file and the providers from the callbacks. Draft deploys cost no credits; function calls do | Stage 4, stage 8 |
| 17 | A Free compute's cold start adds about 1.4 s to the first call; one cycle in 26 took 6 to 8 s | §7.3 |
| 18 | "The first call is no slower than the rest" fails for any new connection; the useful line is "no slower than a new connection to a database in use" | §7.1 row 2, stage 11 |

### 7.1 Stage 1: the spike

**Done, 23 to 24 Nov 2026. Decision: Go (Mark, 23 Nov 2026).** Results, figures and the clean-up list: [`neon-spike.md`](neon-spike.md). Seven rows passed outright; row 2's whole-night reading on the always-on compute was not reliable (the measuring computer was in and out of standby), so stage 11 watches live's first request after a long quiet spell. The spike's code is kept at the tag `archive/neon-spike-2026-11`, not on `main`.

| # | Answer in one line |
| --- | --- |
| 1 | Pass. Neon's median 39 to 52 ms lower than Supabase's on every call, its 95th percentile about 520 ms lower |
| 2 | Free: about 2.1 s on the first call after 10 idle minutes, about 1.4 s of it the sleep. Launch: no cold start after 10 minutes, 1 hour or 4 h 45 min; the 8 h 20 min reading is not reliable |
| 3 | Pass. `create role service_role nologin bypassrls` works in plain SQL |
| 4 | Pass, with a caveat: a 10-second call is cancelled at 8.4 s with `57014`, but by the login role's setting, not the token role's |
| 5 | Pass on codes and times (`55P03` after 6.3 s, `try_again`, nothing written; `57014`; `40P01`). One real difference: `.single()` |
| 6 | Pass. LINE and Google through Better Auth; RLS sees the right user; a forged role refused three ways |
| 7 | Pass. 1,440 runs in 1,440 minutes, none missed or overlapping |
| 8 | Answered: no token is 401; advisory locks work through the pooler; session `SET` leaks through the pooler; PostGIS and btree_gist in `extensions`; type generation works; a minute's cron keeps a Free compute awake |

What follows is the spike as it was planned, kept for the record.

On throwaway Neon projects in the new Free organisation and a throwaway Netlify site. No real data. Its only output on `main` is a write-up with numbers and a yes or no on each point. **Mark then says go or no-go.**

**What it must measure.**

| # | Question | How | Passes when |
| --- | --- | --- | --- |
| 1 | **Latency from Netlify server functions to Neon in Singapore, against today's Supabase in Singapore** | The same two calls, 200 times each, warm, from one Netlify function: a typical read (a product list with its prices, through the data API) and an RPC-style write (a booking function that takes locks and writes). Median and 95th percentile. **Both measured the same way, from today's function region (US East)**, in the same run | **Neon's median and 95th percentile are each no worse than Supabase's by more than 10% or 20 ms, whichever is larger** (Mark's line, 19 Nov 2026) |
| 2 | **Cold start** of a scaled-to-zero compute, and **none on an always-on compute** | First call after 10 idle minutes on a Free project, 20 times. The same on a Launch project with scale-to-zero off, after 1 hour and after a night idle | Always on: the first call is no slower than the rest. Scale-to-zero: the number is written down for staging (Neon says "a few hundred milliseconds"). **Corrected by the spike (point 18):** the always-on line cannot be met as written, because any new connection's first two calls are slow, idle or not (0.75 to 1.1 s against 0.25 s warm). The line used from now on, at stage 11 too: **no slower than a new connection to a database in use** |
| 3 | **Can a role made in SQL bypass RLS?** (our `service_role`) | Create it in SQL with BYPASSRLS; if refused, create it through the Console or API. Read a table whose policy would hide the row | A `service_role` exists that bypasses RLS, and the app's own login role does not |
| 4 | **Does the Data API apply a role's statement timeout?** | `alter role authenticated set statement_timeout = '8s'`, then a 10-second call through the Data API | The call is cancelled at 8 seconds with `57014`. If not, find where the timeout can be set, or fail the point |
| 5 | **Does the Data API handle our RPC calls?** | `.rpc()` and `.schema("platform")` through the supabase-js-shaped client against the real schema: arguments and results of every type we use (arrays, jsonb, composite results), errors with their codes. **Then the gate tests' lock behaviour**: one session holds a product lock at a gate; a booking through the Data API must answer `55P03` after 6 seconds (the function's own `lock_timeout`), the caller must answer `try_again`, and nothing may be written. Also `40P01` and `57014` reaching the caller unchanged | Every code arrives as it does through PostgREST today, at the same times |
| 6 | **LINE and Google sign-in through Better Auth**, with sessions mapped to our "who is calling" functions | Real LINE and Google test channels. Sign in, then a call through the Data API as that user; the two functions must answer the user's id and "not the service role". A token must not be able to claim another role. LINE's HS256 ID token (the case that broke OIDC on Supabase) checked | Both sign in; RLS sees the right user; a forged role is refused |
| 7 | **pg_cron on an always-on compute running the minute hold sweep** | Set `cron.database_name`, restart, schedule `release_expired_holds()` every minute for 24 hours; read `cron.job_run_details` | 1,440 runs, none missed, none overlapping; the sweep's own lock waits do not pile up |
| 8 | The rest of the unknowns from §2 and §3 | `anon` against `anonymous`; transaction advisory locks through the pooler; PostGIS and btree_gist in schema `extensions`; type generation; whether a minute's cron keeps a Free compute awake | Each has an answer in the write-up |

**Netlify's function region, which decides more of the latency than the vendor does.**

- **Where functions run today:** US East. Netlify's default for new sites is `cmh` (Ohio). `docs/PROGRESS.md` (10 Nov 2026) records "Functions run in US East (the plan can't change the region), so each page waits on round trips to Singapore".
- **How it is set:** in the Netlify UI under the site's Functions settings (Region, Configure), then a redeploy; old deploys keep their region. A `region` set for one function in code or `netlify.toml` overrides the site's.
- **Whether the plan allows it:** Netlify's docs say choosing a region is "available on all Pro and Enterprise plans", and the pricing page shows it as not included on Free and Personal. Singapore is offered (`sin`). Pro is $20 a month.
- **Netlify Pro is not taken now (Mark, 19 Nov 2026).** It is a final step of the build, just before go-live: upgrade to Pro and move the functions to Singapore (stage 11, §7.8).
- **So the spike compares Neon and Supabase from US East, both measured the same way.** What it answers is whether Neon is slower than Supabase, not how fast the sites will be. **Absolute latencies will drop for both once the functions move to Singapore**, because every call stops crossing to Singapore and back. A difference of a few milliseconds between the vendors is a small share of a US East round trip and a larger share of a Singapore one, which is why the line has a fixed part (20 ms) as well as a share (10%), and why stage 11 measures again.

**The Supabase side of the comparison uses staging (allowed by Mark, 19 Nov 2026).** The spike may read and write a throwaway shop on `mango-works-staging`, and **must remove it afterwards**: the shop, its users and everything under it, with a count before and after in the write-up to show nothing was left. It touches no other shop's rows and never touches live.

**Rollback:** delete the throwaway projects and site. Nothing else exists. **Done in part:** the Launch project and its organisation were deleted on 23 Nov 2026 (US time); the rest is Mark's clean-up list in `neon-spike.md`. Staging was counted before and after (91 tables, 4,487 rows both times); live was never touched.

### 7.2 If the Data API fails the spike

**Not needed: the Data API passed** (rows 1, 3, 4 and 5). Kept for the record, with one correction from the spike (point 7): running our own PostgREST in front of Neon needs login and request roles of our own **with names other than Neon's** (`authenticator`, `authenticated`), or the Data API left off, because we cannot alter or grant Neon's roles.

In order:

1. **Run PostgREST ourselves in front of Neon**: the same software Supabase runs today, as one small always-on container in Singapore (Fly.io or Railway, a few dollars a month). All 1,510 calls stay as they are, and we set the roles and timeouts ourselves. The cost is one more service to keep running and to watch. It is measured in the same spike before being chosen. (PostgREST's own documentation was not read for this document.)
2. **If that fails on latency too: no-go.** Stay on Supabase and decide again on the events in §6.2. Rewriting 1,510 calls as SQL is not a fallback.

### 7.3 Staging on Neon Free

- **Scale-to-zero cannot be switched off on Free.** The compute sleeps after 5 idle minutes; the first request after that pays the cold start. Mark accepts this on staging. **Measured (spike row 2, point 17):** about 2.1 s on the first call after 10 idle minutes (median of 20; 1.5 to 6.1 s), of which about 1.4 s is the sleep, and the second call is often slow too. One cycle in 26 took 6.1 s and then 7.7 s: inside Playwright's 15-second wait, but close to the 8-second statement timeout. Not "a few hundred milliseconds".
- **Staging runs no schedule at all.** The spike settled it (row 8): with the minute sweep scheduled on a Free project and nothing else connecting, the compute stayed `active` on all 106 minute readings and the job ran 107 times in 107 minutes; five minutes after unscheduling it the compute was `idle`. A minute job on Free means awake all month: 0.25 CU for about 730 hours is about 182 compute-hours against 100 free, after which Neon suspends the compute until the next month. So the sweep cannot be scheduled on a Free staging project, and neither is any other job: no `cron.database_name` call, no pg_cron extension on staging. Nothing breaks: the migration that created the job says a hold that has run out is already left out by reads and bookings, and the next booking releases it. Staging will show run-out holds for longer than live does. The sweep can be run by hand (`select platform.release_expired_holds()`) when a test needs it.
- **So scheduling moves out of the migrations.** Today each job is scheduled wherever pg_cron is available, which on Neon is everywhere, and on Neon the migration's `create extension pg_cron` itself fails in any database but the one `cron.database_name` names (point 8). In the baseline there is no `create extension pg_cron` and no `cron.schedule`; a small per-environment script (stage 7) does both, and it is run on live only.
- **What staging tests and what it does not.** Staging tests screens, sign-in, the data path and migrations. It does **not** test the scheduler, an always-on compute or live's timings. Those are tested on the local stack (pg_cron included), in the spike, and in the rehearsal, which runs on the future live project while it is still empty (stage 8).
- **Limits to watch:** 100 compute-hours a month (400 hours awake at the smallest size); 1 GB of storage (the spike's reading of Free; staging's database is 31 MB and the full schema on Neon 20 MB); a 6-hour restore window.
- **Playwright against staging** already allows 15-second waits; the first test after an idle spell pays the cold start, occasionally 6 to 8 seconds.

### 7.4 Point-in-time recovery on live

Neon's "instant restore" on the Launch plan:

- **What it covers:** the whole database can be put back to any moment inside the window, or a copy made as it was at that moment. The window is **1 day by default and can be set up to 7 days** on Launch (30 on Scale). **Set it to 7 days on live.** It costs $0.20 per GB a month of stored change history, on the main branch only. Because Better Auth keeps users in the same database, users and their data go back together, which is not so today.
- **What it does not cover:** anything older than the window; files in R2; a mistake noticed after 7 days. Neon's page also says restore to a moment is not supported on a branch made from a snapshot restore.
- **So, as well:** a manual Neon snapshot before each migration to live (100 are included), and the runbook's own dump kept outside Neon weekly, as today's runbook keeps one outside the repo. SPEC's "restore drill before Gate A" stays, done on Neon.

### 7.5 The stages

**Fable build** for sign-in, RLS and roles, the data copy and the cutover. **Opus + Fable check** where a mistake cannot reach a booking, money or who may see what. *(Written before Mark's rule of 30 Nov 2026: risky code (migrations, RLS, money, availability, locks) is built on Opus and gets an independent Fable review before merge. Stage 2 follows it (D7, 7 Dec 2026); the other rows are settled when their stages are planned.)*

| # | Stage | Model | Done when | Rollback |
| --- | --- | --- | --- | --- |
| 0 | **Inside Phase 3, from its stage 1: our own "who is calling" functions** (decision 10): `platform_private.app_uid()` and `app_role()` (phase-3-plan §3.11). On Neon their bodies read `request.jwt.claims` (`sub`, `role`), because `auth.uid()` returns null there and `auth.role()` does not exist (spike points 1 and 2) | Fable build (it is Phase 3's) | No new code reads `auth.uid()` or `auth.role()` directly | It is ordinary Phase 3 work; revert with its PR |
| 1 | **Spike** (§7.1). **Done; Go, 23 Nov 2026** | Fable | Mark has a number or a yes or no on every row, and says go or no-go | Delete the throwaway projects and site |
| 2 | **Baseline, roles and local stack.** One baseline made from the final schema (the applied migrations stay as history, unedited) with **no object in, and no reference to, the `auth` schema**: the 38 `auth.uid()` and 6 `auth.role()` uses left in the final schema point at the two functions, and the 13 `auth.users` references at `platform.users` (§8a.1; both done on Supabase first, PRs 2a and 2b); no pg_cron, no `for role postgres`; the bootstrap of roles; explicit grants; the Compose stack; the harness changes of §4; the migration tool, which ends every run on Neon with a schema-cache refresh; CI on both stacks. Six PRs: §8a.2 (the baseline in PR 2d, with the local stack; the Neon-only step and the comparison in 2f). Detail: below | Opus build + independent Fable review, every PR (D7, 7 Dec 2026) | Every database test file passes on the new stack, the rewritten default-grants test and the gate tests included; the baseline loads on a Neon branch whose Data API was enabled while it was empty; a function added by a migration run answers through the Data API with no step by hand | Revert the PR; delete the Neon branch. The Supabase stack and its tests are untouched |
| 3 | **Done (merged as `11d5d8a`, PR 149, 7 Dec 2026).** **Sign-in helper, still on Supabase** (CLAUDE.md rule 3): every sign-in, sign-out, session and "who is this" call goes through one module. **Built, Fable's check done (MERGE, 7 Dec 2026):** `@mango/db/auth/browser`, `/server` and `/proxy`; see `docs/PROGRESS.md` | Opus + Fable check | Playwright sign-in specs pass unchanged; ESLint refuses `.auth.` outside the helper | Revert the PR |
| 4 | **Better Auth behind the helper**, switch off: email and password with bcrypt checking, email link, Google, LINE, both brands' emails through Resend, tokens that carry `role: authenticated` from a constant. **Email verification must be required here too** (Better Auth's `requireEmailVerification`): Supabase's "Confirm email" is on in live and staging and anonymous sign-ins are off (checked 19 Nov 2026, security audit H1), and the move must not loosen either. Users land in the users table of stage 2. Our own HS256 check of LINE's ID token (spike point 15). Detail: below; **the key design and the build outline in PR-sized steps: §8b (decided by Mark, 10 Dec 2026)** | **Every step an Opus build, with Fable reviews named per step (§8b.9; K14, Mark, 10 Dec 2026).** Was: Fable build | Playwright sign-in for every method on both apps with the switch on; a token cannot be made to say `service_role` (the spike's three forgeries refused again); LINE's ID token with a wrong signature refused; with the switch off nothing changes | Switch off; revert the PR |
| 4a | **Done (PR 72, merged as `3f12d4b`, 23 Nov 2026): `exactlyOne()` and `atMostOne()` in `@mango/db/rows`, and ESLint's `singleRowRule` (`packages/config/eslint/boundaries.mjs`), which refuses `.single()` and `.maybeSingle()` outside `packages/db`.** As planned: **`.single()` wrapper in `packages/db`, before the move and still on Supabase** (spike point 13; a separate PR). One helper in `packages/db` gives "exactly one row" and "zero or one row" with PostgREST's error (`PGRST116`) on any backend; the apps' 35 `.single()` calls (and their `.maybeSingle()` calls) move onto it; ESLint refuses both outside `packages/db` | Opus + Fable check | Unit tests of the wrapper for zero, one and several rows; typecheck, lint, unit, database and Playwright suites unchanged on Supabase | Revert the PR |
| 5 | **Data path**, switch off: the five `packages/db` factories gain a Data API side (or the fallback of §7.2); the service path; a signed `role: anon` token for every signed-out call (no token is refused, spike point 5); the wrapper of 4a in use on both sides; the stray `@supabase/*` files brought inside (12 when this row was written; **9 are left on `main` at `a95956d`**, since stage 3 removed the rest; steps 5.4 and 5.5). Detail: below | **Every step an Opus build, in the eight steps 5.0 to 5.7 ("Stage 5 build outline", below); Fable reviews 5.1, and 5.3 with 5.4 in one review; the other steps get an Opus review or the coordinator's check** (Mark's rule of 30 Nov 2026, which replaces this row's earlier "Fable build for the service path and the factories; Opus + Fable check for the stray files") | Typecheck, lint, unit, database and Playwright suites pass on both sides of the switch; the smoke suite passes against a Neon branch | Switch off; revert the PR |
| 6 | **Public listing images to R2**: rule 2's module; R2 for the three public photo buckets (`shop-photos`, `model-photos`, `catalog-photos`) only, with no private bucket (private files stay in each shop's Google Drive, decision 49; `docs/platform/file-storage-design.md`); the six storage policies become server-side checks that hand out upload addresses; a copy script that can be run again | Opus + Fable check (Fable reads the access checks) | Every photo loads from R2 on a copy of staging's data; an upload by a non-member is refused | Switch off: the module reads Supabase Storage again. Files copied to R2 are left; nothing was deleted |
| 7 | **Jobs**: the per-environment scheduling script (§7.3), live only: set `cron.database_name` to the app's database (the ICU `en-US` one made in stage 2's order, never Neon's default `neondb`; point 18) through Neon's endpoint settings (`PATCH /projects/{p}/endpoints/{e}`, `pg_settings`; there is no Console setting), restart the compute, then `create extension pg_cron` and schedule the jobs (spike points 8 and 9). Staging runs none. **No job function calls an extension function unqualified** (Fable's L3 on PR 166): a job runs with pg_cron's search path, not the API's, so each call names its schema (`extensions.`…), checked before the jobs are scheduled. Remove the keep-alive function at cutover, not before | Opus + Fable check (the job SQL is unchanged) | On a Launch project each job runs on schedule (the spike's reference: 1,440 runs in 1,440 minutes, none overlapping); run twice, the script writes once; on staging no job and no pg_cron | Unschedule on Neon. Supabase's jobs were never touched |
| 8 | **Neon projects, staging's move and the rehearsal.** Create the paid organisation, the live project (Launch, always on, Singapore, 7-day window) and the staging project (Free). On each: enable the Data API **while the database is empty**, set its exposed schemas and extra search path through Neon's API, run the bootstrap and the baseline, refresh the schema cache. Move staging first, on Mark's word. Then rehearse the whole cutover into the still-empty live project with a copy of staging's data, time it, and practise the rollback. Detail: below | Fable (the copy script and the rehearsal); Mark runs anything that touches staging | The script runs start to finish without a hand edit; the read-only checks match on both sides; rollback practised once; staging's first month stays under 100 compute-hours | Staging: point its sites back at the Supabase staging project, which is kept. Live project: empty it |
| 9 | **Cutover of live** (§7.6) | Fable, with Mark at the keyboard for every command on live | The checks match and Mark says go | §7.7 |
| 10 | **Clean-up, 30 days later, on Mark's word**: remove the switches and the Supabase side; drop `@supabase/*`; pause, then delete the Supabase projects; update CLAUDE.md, the runbook and the specs | Opus + Fable check | Nothing in the repo names Supabase except history | Before the projects are deleted: restore the switches from git. After: none, which is why it waits 30 days and for Mark's word |
| 11 | **Go-live preparation: Netlify Pro, functions to Singapore** (§7.8). The last step of the build, just before go-live; not tied to the cutover | Mark makes the change in Netlify; Opus + Fable check for the measurement and the test timeouts | Both sites' functions run in `sin`; the spike's three calls measured again from Singapore; live's first request after a long quiet spell watched (the spike's one long-idle reading was unreliable) | Set the region back and redeploy; the plan can be lowered again |

Stages 3 to 7 can overlap once stage 2 is merged; 4 needs 3. Stage 4a needs nothing and can be done before the move starts; 5 needs 4a. Stage 8 needs all of 2 to 7. **Done so far (10 Dec 2026): stages 0, 1, 3 and 4a, and stage 2's six PRs (2a to 2f).** Stage 4's last step needs stage 5's factories (§8b.9).

#### Stage 2 in detail (what the spike added)

The spike makes stage 2 larger than first planned: before, the `auth` schema could be left as it was and re-pointed later; on Neon the schema does not load at all until nothing in it names `auth`.

- **Order on a Neon database** (points 4 and 11): create the database **with ICU `en-US` from `template0`** (`create database <app> locale_provider icu icu_locale 'en-US' template template0`, as the owner role; point 18, decided 10 Dec 2026). Neon's default `neondb` is builtin `C.UTF-8` and is not used for the app. **Create it with `lc_collate` and `lc_ctype` `en_US.UTF-8` as well** (`… lc_collate 'en_US.UTF-8' lc_ctype 'en_US.UTF-8'`), as on local, staging and live, if Neon accepts it (to be tried at stage 2); S2's `mw_icu` was made without them and read `C.UTF-8`, `C.UTF-8`. If Neon refuses, `C.UTF-8` is recorded as a known difference: on an ICU database ICU decides the classes, case and order, and `lc_ctype` still reaches chiefly full-text search's parser, which nothing uses (searched 10 Dec 2026: no `to_tsvector`, `to_tsquery`, `tsvector`, `tsquery` or `ts_*` call, no `pg_trgm` or `unaccent`, and no `lc_ctype` or `lc_collate` reference in `supabase/baseline` or `supabase/migrations`, and no `.textSearch()` in either app; the case-insensitive uses, `ilike` in `order_list()`, `~*` on ASCII-only patterns and `citext` for `customers.email`, fold case through ICU). Then **enable the Data API while it is empty** (enabling it on a database that already has an `auth` schema was not tried and probably fails), **with "Grant public schema access" unticked** (ticked, Neon grants the API roles rights in `public` that no migration wrote, and the grants snapshot of PR 2f would find them; PR 2e), set the exposed schemas (`public`, `platform`) and the extra search path **through Neon's API** (the Console's list was stale in the spike and it has no search-path field; read the result back from the API, not the Console), then the bootstrap, then the baseline, then a schema-cache refresh.
- **Our own "who is calling" functions are in the baseline from the start** (points 1 and 2). `platform_private.app_uid()` and `app_role()` read `current_setting('request.jwt.claims', true)` (`sub` and `role`), which the Data API sets from the checked token as PostgREST does. They return empty with no request (pg_cron, a migration, a console), as phase-3-plan §3.11 says. The 38 `auth.uid()` and 6 `auth.role()` uses left in the final schema (§8a.1), `public.shop_numbers_readable()` among them, call them instead, re-pointed on Supabase first (PR 2a, point 11 d); nothing in the baseline reads `auth.*`. In the spike two stand-ins did exactly this and every policy, booking function and audit row worked.
- **Our own users table is in the baseline from the start** (point 3): **`platform.users`** (D2, 7 Dec 2026), built on Supabase first (PR 2b). The 13 references (8 foreign keys, 3 triggers, 2 reads) point at it; the four feeder triggers on `auth.users` and `auth.identities` are the only part left out of the baseline. Better Auth's session-create before-hook links to it (D3); at cutover it arrives with the platform data (§7.6 step 3). Design: §8a point 4.
- **Built from the final schema, not by replaying migrations** (point 14): 18 migrations now check function bodies by md5 before replacing them (§8a.1). With the convergence done on Supabase first, the baseline is a dump of the converged schema plus a reference-rows file (§8a point 11).
- **Dropped from the baseline:** `create extension pg_cron` and every `cron.schedule` (point 8; stage 7 does both, live only); `supabase_admin`'s three default privileges in `public` and postgres's three there, which after 20261112000100 hold only the owner's own rights (point 12). **Corrected 8 Dec 2026 (PR 2d): not dropped:** the three for `service_role` in `platform` (20261110000100), which `default-grants.test.ts` expects; without them a later migration that creates a `platform` object without naming `service_role` would work on Supabase and fail on Neon. They are written without `for role postgres`, last in `schema.sql`, so they bind to the role that loads the baseline: **every later run on Neon must use that same owner role.** New tables and sequences get no grants by default; new functions are still executable by PUBLIC (Postgres' default), as on Supabase.
- **Roles** (points 5 and 7, row 3). On Neon the Data API brings `authenticator` (the login role), `authenticated` and `anonymous`; they belong to Neon and we cannot alter them or grant `authenticated` to a role of ours. The bootstrap creates schema `extensions` and installs PostGIS and pgcrypto there (the review's F11), and makes `anon`, `service_role` and `platform_server` (`nologin`; `service_role` with `bypassrls`, proven in row 3; `platform_server` without, §8a point 7) and grants all three to `authenticator`, so a token's `role: anon` or `role: service_role` can be taken. It uses Neon's `authenticated` as it is. The 207 grants to `anon` stay as they are. No `app_authenticator` (§3.3 cannot be built). On the local stack (plain Postgres and PostgREST, which we do own) the bootstrap makes all four, with the same names and settings as Neon's (`authenticator` with `statement_timeout = 8s`).
- **The migration tool** (point 10; decision 9, §8): every run on Neon ends with a Data API schema-cache refresh through Neon's API. `NOTIFY pgrst` does nothing on Neon (it is still what the local PostgREST needs, so the tool does whichever the target needs). Without the refresh, a new function or table answers `PGRST202`/`PGRST205` through the API although it is in the database. The tool needs a Neon API key per environment, kept like the other secrets.
- **Type generation** (row 8): `supabase gen types typescript --db-url <address> --schema public,platform` against a Neon address gives today's `database.types.ts` text for text, apart from the `graphql_public` block. The address needs `channel_binding` removed or the CLI is refused. (§2's caveat stands: `--db-url` goes away in CLI v4.)
- **Checks added:** a static check that nothing in the baseline names `auth.` or `platform_server`; `caller-functions.test.ts` reduced to the two functions; the comparison job and its allow-list (§8a point 11); the Data API's `db_schemas` read back, exactly `public, platform`; the baseline loaded on a Neon branch prepared in the order above; one migration run on that branch adding a function, which then answers through the Data API with no hand step.
- **Rollback:** unchanged (revert the PR), plus delete the Neon branch.

#### Stage 4 in detail

- **The token** (row 6): ES256 with a `kid`, `sub` = the user's id, `role: authenticated` from a constant, 900 s, checked by the Data API against our JWKS address (**§8b, decided by Mark on 10 Dec 2026: signed by our own signer, 60 s, not 900 s; who holds the key, where the JWKS is served and how it rotates are there**). The spike's three forgeries (payload changed; signed by another key under our `kid`; an update-user request carrying a role field) are tests here.
- **LINE** (point 15): Better Auth (1.7.27) decodes LINE's ID token without checking its signature in the redirect flow. Keep our own HS256 check with the channel secret. With the `openid profile` scopes LINE's token carries **no email**, so a LINE user may have none.
- **Netlify** (point 16): a new site in the team starts with team-login protection on every deploy, which stops Neon reading the key file (every call then fails 401) and stops LINE and Google reaching the callbacks. Every site and deploy that Neon or a provider must reach has it off; check this on each environment, previews included, before blaming the token.
- **Never use GoTrue's soft delete** (`deleteUser(id, true)`): it keeps name, WhatsApp and access. Only the hard delete in `auth.users` runs the delete feeder that wipes and disables (PR 2b); a script that removes users up to the cutover uses the hard delete, and on Neon the disable is ours (L2, L3).

- **Outside the sign-in helper: four changes stage 4 must make** (C4: Fable's check of PR 149, the stage 3 helper, verdict MERGE, 7 Dec 2026; checked against PR 149's branch, and Better Auth's docs read 7 Dec 2026):
  1. **The platform's `proxy.ts` must let Better Auth's own route through.** Its `publicPaths` (`/^\/(login|auth|offline|api\/outbox\/send)(\/|$)/`) has no `/api/auth/…`, Better Auth's default mount (`/api/auth/[...all]`, https://www.better-auth.com/docs/integrations/next), so a signed-out visitor's sign-in request would be redirected to `/login`. Either add the route to `publicPaths`, or mount Better Auth under `/auth` with its `basePath` option (default `/api/auth`, https://www.better-auth.com/docs/reference/options), which the existing `auth` entry already covers. Moto Mangos' `proxy.ts` is checked the same way.
  2. **Each app has its own Better Auth instance.** The helper (`@mango/db/auth`) takes no app argument, and the branded emails cannot come from the environment alone: the email callbacks (`emailVerification.sendVerificationEmail`, `emailAndPassword.sendResetPassword`, the magic-link plugin's sender) are set per instance in its server configuration (proven by documentation, the options page above). So each app registers or passes its own instance to the helper, with its own templates, cookies and providers' callback addresses (point 10's option b).
  3. **LINE's `bot_prompt` (Moto Mangos only).** Today the Moto Mangos login form passes `bot_prompt: "aggressive"` as `queryParams` through `signInWithProvider()`. Fable read Better Auth as setting provider parameters on the server only; **the docs say otherwise in part**: `signIn.social` accepts `additionalParams`, which go into the authorization address, with reserved keys (`state`, `redirect_uri`, `scope`, …) refused with a 400 (https://www.better-auth.com/docs/concepts/oauth). The built-in LINE provider's server options name no such parameter (only `prompt` among the common ones; https://www.better-auth.com/docs/authentication/line), and `authorizationUrlParams` exists only in the Generic OAuth plugin (https://www.better-auth.com/docs/plugins/generic-oauth). So: keep it on the client as `additionalParams`, or, if it should live in the Moto Mangos instance's configuration as Fable proposes, use the Generic OAuth plugin's `line()` helper with `authorizationUrlParams`. **Needs a trial:** that `bot_prompt` is not a reserved key and reaches LINE's consent screen.
  4. **`/auth/callback` and `/auth/confirm` must stay on the path.** Better Auth finishes the exchange on its own route (by default `/api/auth/callback/<provider>`) and then redirects to the sign-in call's `callbackURL` (https://www.better-auth.com/docs/basic-usage). On Moto Mangos, `syncRoleAfterSignIn()` runs in `app/auth/callback/route.ts` and `app/auth/confirm/route.ts`; if the redirect skipped them, the admin role sync would not run. So `callbackURL` (and `newUserCallbackURL`) point at these routes, or the sync moves into Better Auth's own hooks. The same applies to password sign-in if Moto Mangos ever offers it. **Skipping the route can only lose a grant, never keep one; prefer the sync in the session-create hook beside the link** (L5, Fable's re-check, 7 Dec 2026).

#### Stage 5 in detail

- **The signed-out path** (point 5): a request with no token is refused (HTTP 401); it is not run as `anonymous`. The public client factory sends a signed `role: anon` token, as Supabase's anon key is today. (A token with no `role` claim would run as Neon's `anonymous`; never issue one.)
- **The service path** (row 3, row 8): a short-lived `service_role` token signed on the server, or a direct pooled connection with `set local role service_role` inside a transaction (works; role and claims are gone after commit). The direct way **cannot** be used for `authenticated` (point 7).
- **Session settings through the pooler leak** (row 8): a session `set` on one pooled client was seen by another. Only `set local` inside a transaction, as §3.4 pitfall 2 says.
- **`.single()`** (point 13): the Neon side must go through stage 4a's wrapper. With no rows Neon returns `null` and no error; with several, the first row and no error. Any caller that relied on the error for "not found" or "must be unique" would otherwise go wrong quietly.
- **Error text** (row 5): codes and HTTP statuses match PostgREST's on every check but `.single()`; messages differ (`42501` has no "GRANT …" hint; "function not found" and "schema not exposed" are worded differently). Nothing may branch on message text.
- **Timeouts** (point 6, row 4): every request runs with the login role's 8 seconds, whatever role the token names; `anon` (3 s on Supabase today) gets 8 s too. We cannot change it. A function's own `set statement_timeout` does not cancel a running call; its own `set lock_timeout` does work, which is the 6-second rule. So "6 s under 8 s" holds on Neon because Neon's default happens to equal Supabase's. **A runbook line**, and the smoke suite reads `statement_timeout` through the Data API as each role, so a change of Neon's default is caught.
- **Smoke suite additions:** `.single()` against zero and several rows through the wrapper; a call with no token (401); a public read with the anon token; `statement_timeout` as each role; a held lock answering `try_again`.

#### Stage 5 build outline (steps 5.0 to 5.7)

**Proposed 12 Dec 2026, from `main` at `a95956d`. Docs only: no code, migration, database or test run.** **Mark answered the open questions on 12 Dec 2026: (a) for each, as recommended** (the table at the end). Everything else here follows decisions already made (§8a point 7, §8b, D5, K1 to K15).

**Every step is an Opus build** (Mark's rule of 30 Nov 2026). **Fable gives two reviews: one of 5.1, and one of 5.3 and 5.4 together.** Between them they cover all of the stage's risky code: the tokens and the signer's callers, the service path for service code and for scripts, the 14 price-writing functions, and the one migration's grants. The other steps add no signer caller, no grant and no lock. They get an Opus review or the coordinator's check. Every step merges with the switch off, and tests are written and seen red first, as in stages 2 and 4.

**Rules every step keeps** (decided; restated so each PR can be checked against them):

- **With the switch off, both apps behave exactly as today.** The Supabase side of each factory is unchanged, nothing on the Neon side is loaded, and none of its variables is read. Each step has a test for this.
- **Signed-out calls on Neon send the `anon` token** from the signer (10 minutes, signed on the server when needed, never in a browser, K4). **No request goes out without a token**: the data path throws before sending one, because Neon refuses it with 401 (spike point 5). No token without a `role` claim is ever issued: the signer has no function that could make one.
- **The service path.** Service code uses a 60-second `service_role` token from the signer (K10). **Scripts alone** (the seed, the copy, the cutover checks) use a direct pooled connection, with `set local role service_role` inside a transaction. They never use a session `set`, which leaks through the pooler (spike row 8), never act as `authenticated` (spike point 7), and never hold a signing key (K11).
- **The 14 price-writing functions are called through `platform_server` on Neon** (§8a point 7, D5). They are never called as `authenticated`, and `platform_server` is never treated as `service_role`: no function body names it, and stage 2's static check enforces that.
- **The retry rule goes by status and code only, never by message** (§8b.6):
  - 401 `PGRST301` or `PGRST303`: sent again once with a new token, whatever the method.
  - 400 with no error code: sent again once, for `GET` and `HEAD` only. Never for a write (`POST`, `PATCH`, `PUT`, `DELETE`), and never for any RPC call, whatever its method.
  - 500: never sent again.
- **Nothing branches on an error's message text** (CLAUDE.md; spike row 5). `.single()` and `.maybeSingle()` go through stage 4a's `exactlyOne()` and `atMostOne()` on both sides, and ESLint already refuses them elsewhere.
- **Timeouts.** On Neon every request runs with the login role's 8 s, whatever role its token names (spike point 6). The runbook gets a line saying so (5.7), and the smoke checks read `statement_timeout` through the Data API (5.6).

| Step | PR content | Build | Fable review | After | Done when |
| --- | --- | --- | --- | --- | --- |
| 5.0 | **Trials on a throwaway Neon project.**<br><br>**Who makes what (as in step 4.0, K15):** Mark makes the project himself (Free, Singapore, Data API on while the database is empty). **The throwaway key set is served the way 4.0's was: from a throwaway Netlify site that Mark makes, as a draft deploy, with team-login protection off so Neon can read it** (spike point 16; 4.0 used the site `mango-neon-trials` and its alias `trials`). The build chat prepares the files: a throwaway key pair made with `packages/db/jwks/new-key-pair.mts` (its private half only in a git-ignored env file), and the key set file to serve. **Mark deploys the file and registers its address with Neon himself**, then checks it with `packages/db/jwks/check-addresses.mts` (200, no redirect). He gives the build chat the Data API's address and an owner address in that git-ignored env file. **The build chat creates no account, site, role or key on a hosted service.** It may run SQL as that owner, on that database only.<br><br>**(1) Every 400 with no error code** that the Data API gives. Causes to try: an unknown `kid`; a malformed token (not three parts, bad base64, bad JSON); a bad header (`Accept`, an `Accept-Profile` or `Content-Profile` naming a schema that is not exposed, `Prefer`, a stray `apikey`); a bad query (unknown column, bad operator, bad `select`); a bad body (not JSON, a wrong type); a refused role (one that does not exist, one not granted to `authenticator`). Each cause is tried with `GET`, `HEAD`, `POST`, `PATCH` and `DELETE`, and with an RPC sent by `POST` and by `GET`, against a counter table that shows whether anything ran before the refusal. Status and code are recorded for each. Then the retry rule is checked against the list.<br><br>**(2) supabase-js's client against Neon's address** (Q2, decided (a): this item is its condition), at the version `packages/db` pins: the headers it sends (`apikey`, `X-Client-Info`), `.from()`, `.rpc()` and `.schema("platform")`, and `exactlyOne()`/`atMostOne()` on 0, 1 and several rows.<br><br>**(3) `statement_timeout` read through the Data API** as `anon`, `authenticated`, `service_role` and `platform_server`.<br><br>**(4) A direct pooled connection through `pg`**, the driver the scripts will use: `set local role service_role` inside a transaction runs as that role and is gone after commit and after rollback; `set local role authenticated` is refused; a session `set` is seen by another client.<br><br>**(5) Error text** (Q4, decided (a): this item is its condition): reasons our SQL raises (`P0001`, `22023`) and the constraint names we chose reach the caller unchanged.<br><br>**Output on `main`:** a write-up under this outline, and §8b.6 corrected wherever a trial disagrees. The trial code is kept at a tag | Opus | None. If a trial changes the design, a short Fable read of the change | Nothing. Can run beside 5.1 | Every item has a yes or no, with numbers. The retry rule is confirmed against every 400 found, or a change is put to Mark. Mark deletes the project, working from the list |
| 5.1 | **The data path's core and the four server factories, switch off. This step unblocks 4.7.**<br><br>**In `packages/db/src`:**<br>- **The switch is the existing sign-in switch, `NEXT_PUBLIC_MW_SIGN_IN`, read on the server** (Q1, decided (a): there is no second switch). `better-auth` means the Neon data path too; unset or `supabase` means today's. The factories ask 4.3's one reader (`signInProvider()` in `packages/db/src/auth/switch.ts`), which already throws any other value rather than read it as either side.<br>- **The Data API's address** in `MW_DATA_API_URL`: server-only, no `NEXT_PUBLIC_` name, read only in `env.ts`. ESLint refuses the name anywhere else.<br>- **One fetch that every Neon-side client uses.** It asks for a token on every call and throws rather than send a request without one. It applies the retry rule by status and code, treating any `/rpc/` path as an RPC whatever its method. It never sends again a body that cannot be sent twice. A retry asks the signer for a **new** token, never for the kept `anon` one: this needs a signer call that drops the kept token, which is 4.1's code and so part of this review.<br><br>**The factories' Neon side:**<br>- `server.ts` and `platform-server.ts` sign `userToken()` on every call from `getSessionUser()`'s checked session, and use `anonToken()` when there is no session. They set no cookies on the Neon side: the sign-in helper reads the session.<br>- `public.ts` uses the `anon` token.<br>- `admin.ts` signs `serviceRoleToken()` on every call. Its 11 app callers, `bookOnline()` and the Netlify functions do not change.<br>- `client.ts` gets no Neon side (K3). Its one caller uploads photos, which is stage 6's.<br>- `.storage` is not on the Neon side. The four marketplace files that upload photos get a storage client from `packages/db` that always uses Supabase, until stage 6's module replaces it. No site turns the switch on before stage 8, and stage 8 needs stage 6.<br><br>**One migration, on both stacks** (`<timestamp>_platform_request_settings.sql`; CLAUDE.md's migration rules apply: EXECUTE revoked from PUBLIC and `anon` first, then granted by name; `default-grants.test.ts` and the grants snapshot updated). A read-only function that answers the caller's `app_role()`, `app_uid()` and `statement_timeout`. It is **`security invoker`** (a definer function would report its owner, not the caller) and **`stable`**, with an empty search path. It lives in schema **`platform`**, never `public`: under option A (P1, step 4.2) PUBLIC has no USAGE on `public` on the new stack, and `platform_server` and `better_auth_login` never get it. It is granted to `anon`, `authenticated` and `service_role` only; **`platform_server` gets no grant on it** (Q3, decided (a)), and it is not reachable as `better_auth_login`. Before the build, check that `anon` holds USAGE on `platform` on both stacks; if it does not, the step stops and asks rather than grant it. The tests here and the smoke checks in 5.6 use it to see which role a call ran as.<br><br>**Tests, each seen red first:**<br>- The switch, as each factory reads it: off (unset, `supabase`), on (`better-auth`) and a refused value. Off loads nothing of the Neon side and reads none of its variables.<br>- The fetch's retry table, one test per status, code and method: a 400 with a code, a 401 with another code, a 500, the same answers with their messages swapped, and an RPC sent by `GET`.<br>- A retry gets a new token, and no request is sent without one.<br>- The new function, called as each of `anon`, `authenticated` and `service_role`, reports that role and that `sub`, not its owner's; `platform_server` is refused it.<br>- Each Neon-side factory, against the local stack, runs as its role with the right `sub` (read through the new function).<br>- `exactlyOne()` and `atMostOne()` through each Neon-side factory on 0, 1 and several rows.<br>- `bookOnline()` through the real admin factory runs as `service_role` and answers `try_again` for `55P03`.<br>- With the switch off, each factory gives today's client | Opus | **Yes: the whole diff** (the tokens and the signer's callers, the service token, the retry rule, the migration's function and grants) | 4.1 and 4.2 (merged); 4.3 for the switch's reader (PR 179). It need not wait for 5.0: the rule never sends a write twice, whatever 5.0 finds | Every server factory has its Neon side behind the switch. The new stack's suites pass, with the real factories wherever a test goes through one. With the switch off nothing changes: typecheck, lint, unit and database suites on Supabase |
| 5.2 | **Both apps built against the new stack: the first test in a built app.**<br><br>A CI job beside 4.1's `test:jwks-served` builds each app with the switch on (`NEXT_PUBLIC_MW_SIGN_IN=better-auth`, which moves sign-in and the data path together; Q1, decided (a)), against the local stack (PostgREST and Better Auth's tables), and serves it with `next start`.<br><br>**Tests, seen red first** with the factories' Neon side stubbed out:<br>- **A session from `getSessionUser()` in the built platform app is accepted by `userToken()`.** Sign up, verify through the captured mail, sign in, and load a page that reads through `platform-server`. The page shows that user's own rows, which RLS lets through, and none of another shop's.<br>- A signed-out page of each app reads public data with the `anon` token.<br><br>No app code changes. If the build shows that one is needed, the PR names it | Opus | No: Opus review | 5.1; 4.3. Moto Mangos signed in waits for 4.4 and is added in 4.7 | The job passes in CI for both apps. 4.7's Playwright starts from its set-up |
| 5.3 | **The 14 price-writing functions through `platform_server`.**<br><br>**In `packages/db`:**<br>- A server-only factory for the 14 alone (`@mango/db/price-writer`; the name is settled in the build). It signs `platformServerToken()` on every call from the checked session, on the `platform` schema, and is typed to `.rpc()` of the 14 and nothing else: no `.from()`. With the switch off it is the user's own client, as today.<br>- The list of the 14 moves from `packages/db/testing` into `src`: one list for the app, the tests, and a check that it equals the Neon-only grant file's list.<br><br>**Callers:**<br>- `lib/staff-booking.ts`: `create_order`, `hold_order`, `reserve_order`.<br>- `lib/order-calls.ts`: the 14, chosen by the list. Every other function (the payment functions, `save_customer`, the status functions) stays on the user's own client.<br>- The order page's actions and New order's actions. The token is asked for only after `getSessionUser()` and the call's pricing have run: with no session there is no token, and the call is refused before anything is sent.<br><br>The retry rule is 5.1's, so an RPC's 400 is never sent again. ESLint lets only those two library files import the factory.<br><br>**Tests:**<br>- The database test files keep PR 2e's helper, which already sends the 14 as `platform_server` on the new stack, and take the list from `src`.<br>- The Playwright helpers that call one of the 14 directly for set-up (§8a counted 4 files) send it the way the app does.<br><br>**Tests, each seen red first:**<br>- For each of the 14, the app's caller sends `platform_server` with `sub` set to the staff member (a fake fetch reads the claims), and every other order call sends the user's own token.<br>- On the new stack, `authenticated` is refused `42501` on each of the 14; on Supabase it is still accepted. This goes in `price-writers.test.ts`, which also gets whatever cases from §8a point 7's trials it does not have yet: a mechanic, another shop's member, a user with no membership, and a token with no `sub` are each refused as today, with nothing written; an owner and a manager are accepted; the price-change, waive and edit-time permissions refuse as they do today.<br>- `reserve_order()` with a coupon, through the real factory, answers `try_again` for `55P03`, `57014` and `40P01`.<br>- No function body names `platform_server` (stage 2's static check still passes) | Opus | **Yes: one review with 5.4.** Fable reads both diffs in one sitting, and neither merges before that | 5.1 | On the new stack no staff call reaches one of the 14 as `authenticated`. With the switch off every call is as today |
| 5.4 | **Scripts: the direct connection, and two scripts brought inside `packages/db`.**<br><br>**A Node-only entry for scripts** (`@mango/db/direct`):<br>- A pool from an address in an env file that is never committed (`MW_DIRECT_DATABASE_URL`, read in one file).<br>- One function that runs a callback inside a transaction with `set local role service_role`. It never uses a session `set` and refuses any other role, `authenticated` included.<br>- It reads no signing key (ESLint's `signer-only` rule already refuses that). ESLint also refuses the entry in both apps' `app/`, `lib/` and `components/`.<br><br>On Supabase, scripts keep the service-role key, but through a script entry in `packages/db` instead of their own `@supabase/supabase-js` import. `apps/platform/scripts/seed.mts` and `scripts/load-bsr-pricing.mts` move onto it. The seed's users stay with 4.6.<br><br>**Tests, each seen red first, on the local stack:**<br>- Inside the callback, `current_user` is `service_role` and RLS is bypassed.<br>- After a commit, and after a rollback, the same pooled connection is back to the login role, with no claims.<br>- A session `set` is refused, and so is any role but `service_role`.<br>- Two callbacks on one pool do not see each other's role.<br>- Each script's dry run passes on both stacks | Opus | **Yes: in 5.3's review** | 5.1. Stage 8's copy and the cutover checks use the same entry | Scripts reach the new stack only through the entry, and no script reads a signing key |
| 5.5 | **The other stray `@supabase/*` files, and the rule closed.**<br><br>Nine files are left on `main` at `a95956d`. `docs/PROGRESS.md`'s list had more; stage 3 took out the proxies, the confirm routes and `sync-role.ts`. 5.4 takes two, and this step takes the other seven:<br>- The two `scripts/create-line-provider.mjs` become one script in `packages/db`. It is Supabase-only and goes in stage 10.<br>- The marketplace's `lib/admin-queue.ts` and `lib/stations/merge.ts` take their client type from `@mango/db`.<br>- Both apps' `tests/db/helpers.ts`, and the platform's `e2e/shop-settings.ts`, make their clients through `@mango/db/testing`.<br><br>Both `supabaseAllowed` lists are emptied and removed. ESLint then refuses `@supabase/*` in every app and package except `packages/db`.<br><br>**Branches on error text** (moved here from 5.1). A search on 12 Dec 2026 found seven places, in `packages/booking/src/try-again.ts`, `lib/tenant-settings.ts`, `lib/fleet.ts`, `team/actions.ts` and `settings/pricing/actions.ts` (platform), and `lib/photos.ts` (marketplace, two places). Under Q4 (a) each place that reads our own raised reason or our own constraint name must **check the error's code first**; any that does not gets the code check here (for example `tenant-settings.ts` and `team/actions.ts` compare the message alone). `photos.ts` reads Storage's text and goes with stage 6.<br><br>**Tests, seen red first:** the lint rule's own test (a file in each app and in `packages/booking` that imports `@supabase/supabase-js` is refused); the moved files' unit tests; for each place given a code check, the same text under another code is no longer read as the reason | Opus | No: Opus review | 5.4; 5.0's item (5) for the error-text part | No file outside `packages/db` imports `@supabase/*`, and PROGRESS's list is closed. Every read of our own error text checks the code first |
| 5.6 | **The smoke checks, and the admin pages that run them on live** (§8b.6).<br><br>**In `packages/db`:** one server-only list of checks. Each goes through 5.1's or 5.3's factories, or a plain fetch with no token, so the step adds no signer caller.<br>- **Safe on live:** a call with no token answers 401; an `anon` read of a public table works; `statement_timeout` is 8 s as `anon`, `authenticated` and `service_role` (through 5.1's function; not as `platform_server`, Q3, decided (a)); one of the 14 called with the admin's own token is refused `42501`. **That call's arguments name no existing row (the nil uuid for every id)**, so if the refusal ever failed it would end in a not-found error and write nothing. The check passes only on `42501`; any other answer, not-found included, fails it.<br>- **On a Neon branch only, never live:** `exactlyOne()` and `atMostOne()` on 0 and several rows; a held lock answering `try_again` (a gate, as in the database tests).<br><br>A runner (`npm run test:smoke -w @mango/db`) runs them against a Neon branch, with that environment's own key from an env file, never live's (K11).<br><br>**The platform:** a platform-admin page that runs the live-safe checks when a button is pressed, and shows each result and **the `kid` the platform signs with**. **Moto Mangos** shows its own `kid` on its existing `/admin` page (admins only; Q5, decided (a)).<br><br>**Tests, seen red first:**<br>- The page refuses anyone who is not a platform admin: signed out, a shop's staff, a Moto Mangos admin.<br>- Each check's pass and fail against the local stack.<br>- On the local stack, the same price-writing call with the nil-uuid arguments, made by a role that **is** granted it (`platform_server` for an owner), fails with not-found and writes nothing (row counts before and after).<br>- Moto Mangos' `/admin` page shows its `signingKid()` to an admin and refuses everyone else.<br>- The page shows `signingKid()` and no key material | Opus | No: Opus review. The reviewer checks that the step adds no signer caller and that the gate is the platform-admin check | 5.1, 5.3 | The runner passes against a Neon branch (one Mark makes, or 5.0's project), and the page passes against the local stack |
| 5.7 | **Close the stage.**<br><br>**Row 5's "done when":** typecheck, lint, unit, database and Playwright suites pass on both sides of the switch (the Playwright job with the switch on that 4.7 adds, now with the order screens too), and the smoke runner passes against a Neon branch.<br><br>**The runbook gets:**<br>- **The 8-second line.** On Neon every request runs with the login role's 8 s, and we cannot change it. The 6-second lock timeout stays under it only because Neon's default equals Supabase's. The smoke checks read it, and a change in Neon's default stops a publish or the cutover until the lock rules have been looked at again.<br>- The one switch, `NEXT_PUBLIC_MW_SIGN_IN`, moves sign-in and the data path together on a site; rolling back is that one value (Q1, decided (a)).<br>- The variables each site needs: `MW_DATA_API_URL`, and the signing key it already has from stage 4. The direct address is for scripts only and is never set in a site.<br>- The platform-admin page as the place where live is checked.<br><br>The write-up for this plan and `docs/PROGRESS.md` | Opus | No: the coordinator's check against row 5's "done when" (Q6, decided (a)) | 4.7, and 5.0 to 5.6 | Row 5's "done when" is met, and Mark says stage 5 is done |

**Order with stage 4.** **Step 5.1 unblocks 4.7**, and 4.7's Playwright starts from 5.2's set-up. Stage 4 therefore closes at 4.7 once 5.1 and 5.2 are merged, without waiting for 5.3 to 5.6. Stage 5 then closes at 5.7, which runs the Playwright job that 4.7 adds with every screen. The order of work:
- 5.0 and 5.1 can start now (4.1 and 4.2 are merged).
- 5.2 needs 4.3 (PR 179).
- 5.3 and 5.4 follow 5.1 and can be built side by side.
- 5.5 follows 5.4, and 5.6 follows 5.3.

**Fable's load for stage 5: two reviews** (5.1; 5.3 with 5.4), plus a short read in 5.0 only if a trial changes the design. **Monthly cost: $0** (a throwaway Neon Free project).

**Open questions for Mark (stage 5). Decided by Mark, 12 Dec 2026: (a) for each, as recommended.** The options and recommendations are kept as written, as history; the outline above is written to the answers.

| # | Question | Options, and what changes for a user | Recommendation, and Mark's answer |
| --- | --- | --- | --- |
| Q1 | **Does the data path have its own switch, or does it follow `NEXT_PUBLIC_MW_SIGN_IN`? And what happens if one is on without the other?** | **(a) It follows the sign-in switch:** one variable, and `better-auth` means Neon data as well. Mark sets one value on a site, and its staff sign in with Better Auth and read from Neon. No mixed state can exist, and rolling back is one value. The cost: a name that says "sign-in" also moves the data, and the value is in the browser bundle (it is not a secret).<br>**(b) Its own server-only switch (`MW_DATA_PATH`), with a mismatch refused** by each app's prebuild and at first use. Mark sets only one of the two, and the deploy fails with "data path and sign-in must both be on or both off", so the previous deploy stays live. A rollback must also turn off both, or it is refused.<br>**(c) Two switches and no check.** With sign-in on and data off, a staff member signs in with Better Auth, but Supabase's API cannot check our token: every page reads as signed out and shows no shop data. With data on and sign-in off, Supabase sessions are signed into Neon tokens: that works while the ids match, but a new sign-up lands in Supabase's users and not Neon's | **Decided (Mark, 12 Dec 2026): (a): the data path follows `NEXT_PUBLIC_MW_SIGN_IN`; there is no second switch.** Recommended: **(a).** It gives the same safety as (b) with one variable fewer, and rolling back takes one change. The two half-on states have no use: Better Auth's sessions cannot reach Supabase's data, and Supabase's sign-ups would split the users. If Mark wants the name to say what it does, (b) is the safe alternative. Never (c) |
| Q2 | **Which client does the Neon side use?** | **(a) supabase-js's `createClient`, with our fetch.** No new dependency, and one client type under the switch for about 1,510 call sites. Our fetch can strip the `apikey` and `X-Client-Info` headers if 5.0 shows Neon minds them. But stage 10's "drop `@supabase/*`" then keeps supabase-js as the data client.<br>**(b) `@supabase/postgrest-js` directly:** the PostgREST client that supabase-js wraps. It is already installed under supabase-js, but becoming a direct dependency needs a yes. Today's factories return supabase-js clients, so the client types change across both apps.<br>**(c) Neon's own client (`@neondatabase/neon-js`), which the spike used:** a new dependency, and a third client type.<br>Nothing changes for a user under any of them | **Decided (Mark, 12 Dec 2026): (a): supabase-js's `createClient` with our fetch, subject to 5.0 item (2); stage 10 asks again about `@supabase/postgrest-js`.** Recommended: **(a) now.** At stage 10, ask again whether to swap it for (b), which then only changes types |
| Q3 | **May `platform_server` execute the settings function, so the smoke checks read its `statement_timeout` too?** | **(a) No.** `platform_server` keeps exactly the 14 (§8a point 7, "and nothing more"). The smoke checks read the setting as `anon`, `authenticated` and `service_role`. Every request runs under the login role's setting whichever role its token names (spike point 6), so a change in Neon's default shows up in all three.<br>**(b) Yes, through a Neon-only grant.** §8a point 7's list and the Neon-only step's end check each gain one function.<br>Nothing changes for a user | **Decided (Mark, 12 Dec 2026): (a): no grant to `platform_server` on the settings function.** Recommended: **(a).** The setting is the login role's, so a fourth reading adds nothing, and a role whose access is exactly the 14 is easier to check |
| Q4 | **Do reasons that our own SQL raises count as "message text"?** For example `currency_locked` (`lib/tenant-settings.ts`), `charge_rules_changed` (`try-again.ts`), and a constraint name in `lib/fleet.ts` | **(a) Allowed, when the code is checked first and the text is ours:** a reason our SQL raised, or a constraint name we chose. This is how `order-calls.ts` reads `P0001` today, and 5.0 proves Neon passes the text unchanged. Text that PostgREST, Neon or Storage writes is never read.<br>**(b) Every reason gets an error code of its own** (`RSV05`-style), with a migration for each function touched.<br>Nothing changes for a user: Settings answers "currency locked" the same way either way | **Decided (Mark, 12 Dec 2026): (a): our own raised reasons and our own constraint names may be read after the error's code is checked, once 5.0 item (5) shows Neon passes them through unchanged; text written by PostgREST, Neon or Storage is never read** (the code checks: step 5.5). Recommended: **(a).** The rule exists because the providers' wording differs (spike row 5), and our own text is not theirs. `photos.ts` reads Storage's text and is fixed in stage 6 |
| Q5 | **Where does Moto Mangos show the `kid` it signs with?** | **(a) A line on its existing `/admin` page** (admins only). Someone doing a rotation signs in to read it.<br>**(b) A public health route answering the `kid`** (a `kid` is public). It can be read without signing in, but costs a function call on every read and is one more public route.<br>Nothing changes for a customer | **Decided (Mark, 12 Dec 2026): (a): on its existing `/admin` page.** Recommended: **(a)** |
| Q6 | **Does stage 5 close with a Fable check of the whole stage, as stage 4 does at 4.7?** | **(a) No:** the coordinator checks row 5's "done when". Fable will already have read every risky diff (5.1; 5.3 with 5.4), and 4.7's Fable check covers sign-in.<br>**(b) Yes:** one more Fable session.<br>Nothing changes for a user | **Decided (Mark, 12 Dec 2026): (a): no closing Fable check; the coordinator checks row 5's "done when" at 5.7.** Recommended: **(a).** It keeps Fable to two sessions for the stage |

#### Stage 8 in detail

- **Each project is prepared in stage 2's order** (Data API on the empty database, schemas and search path by API, bootstrap, baseline, cache refresh). Live also gets stage 7's `cron.database_name` call and a compute restart before its jobs are scheduled; staging gets none.
- **The reference rows are replaced whole, never merged** (PR 2e): the copy deletes `public.stations`, `public.ranking_settings` and `public.vehicle_types` as the baseline loaded them and writes the source's rows in their place, ids included. The baseline's station ids are made again at load (PR 2d), so a merge by id would keep two copies of each station.
- **Staging's sites and previews** must not have Netlify's team-login protection where Neon or a provider has to reach them (point 16).
- **Every migration run after this,** on staging and on live, ends with the schema-cache refresh; the runbook says so.
- **Before the copy, the open point 18 check** (Mark, 9 Dec 2026): `platform_private.norm()` is inside three unique indexes and `customers_email_check` is checked again on the copy, and the providers' space and case rules differ (staging's `[[:space:]]`/`\s` match U+001C to U+001F, Neon's do not). A read-only check on live finds rows whose `norm()` inputs or customer emails hold any code point where the providers differ (and the letters whose `lower()` differs, for the name and plate indexes); if any exist, Mark decides before copying. Point 18 is decided (ICU `en-US`): `norm()`'s three indexes are built by ICU `en-US` at the copy, with the same classes and case functions as staging and live, so the check looks for the five Unicode 15.1 code points of S2 and the 44 characters that sort differently.
- **A runbook step for ICU's standing cost** (point 18, Fable's S3). After Neon moves its image to another ICU version (its `pg_collation_actual_version()` for `en-US-x-icu` no longer equals `datcollversion`): Postgres warns of a **collation version mismatch**; reindex every index on text whose order ICU decides (the unique name indexes, `norm()`'s three, any `order by` index), in the CLAUDE.md lock order, then `alter database <app> refresh collation version`, then read `datcollversion` back. Check after every Neon image upgrade, on live and staging; nothing in the app changes.

**Files after decision 49** (private files in each shop's Google Drive, designed in `docs/platform/file-storage-design.md`): only public photos move to R2, so §2's "private documents by presigned address" and §5's "50 GB of files with documents" no longer apply; at 50 shops the public photos stay inside R2's free 10 GB. Private files are outside the restore window as well as outside R2: the shop's Drive is their only copy.

### 7.6 Cutover

Data copy is by dump and restore, not by replication. The database is small (minutes to copy), Neon's import assistant refuses Supabase, and replication out of Supabase needs its paid IPv4 add-on for little gain.

Before the day:

1. **Live is brought up to `main`, 2a and 2b included, by the normal push at least two weeks before the cutover, and only on Mark's word "publish"** (D1, 7 Dec 2026). Live then holds the converged schema and `platform.users`. **Before any "publish" to live, one read-only select on live** (Fable, review of PR 169): `select datlocprovider, datcollate, datctype, datlocale from pg_database where datname = current_database()` on the app's database, to confirm live is ICU `en-US` like staging (`i`, `en_US.UTF-8`, `en_US.UTF-8`, `en-US`). Everything under open point 18 assumes it; Mark runs it, or says who does. **Done 10 Dec 2026 (the coordinator, read-only):** `i`, `en_US.UTF-8`, `en_US.UTF-8`, `en-US`, `datcollversion` `153.121`, Postgres 17.11, `en-US-x-icu` `153.121`; S1 settled.
2. **Live's schema is diffed once against a local replay of `main`**, with the comparison job's allow-list (§8a point 11). Anything else that differs is fixed before the day.
3. Register the new sign-in return addresses with Google and LINE (they move from the Supabase project's address to our own domains). Keep the old ones registered.
4. Lower nothing and delete nothing on Supabase.

On the day, in a quiet hour for Bangkok:

1. Both sites to a maintenance page. From here no write reaches Supabase.
2. Take the runbook's backup of live (`docs/RUNBOOK-GO-LIVE-PLATFORM.md`), outside the repo as it says.
3. Dump data only from `public`, `platform` and the users (`auth.users`, `auth.identities`), over the direct connection. Restore into the Neon project, which already holds the baseline schema (with the Data API enabled before it was loaded, and its cache refreshed after the last migration). **Our users table arrives with the platform data** (`platform.users`, D2); **only Better Auth's tables are built from `auth.users` and `auth.identities`** (the users, their accounts with the bcrypt hashes, LINE and Google identities), with ids equal to ours. Nothing may be restored into Neon's `auth` schema, which we cannot write (spike point 3). Reset every sequence. **Load `platform` with triggers off and keep every `order_charges.batch` as dumped** (`pg_restore --disable-triggers`, or `session_replication_role = replica`): the `order_charges_batch` trigger (`20261213000100`, issue 139) would otherwise overwrite every batch, and one COPY is one transaction, so each order's charges would collapse into one batch and no credit would take back a line any more (the billed period, Return early and a carried price change would all read wrong). A full dump and restore keeps them too. Keep every orders.charge_rules as dumped: with triggers on, the orders_charge_rules insert trigger (20261214000100) would overwrite each order's rules with its shop's current settings; step 4 compares orders.charge_rules on both sides.
4. Run the same read-only checks on both sides and compare (a script written in stage 8, in the manner of the runbook's `checks.sql`, which I did not read): row counts per table, sums of money columns, the count of live reservations and blocks, the highest order number, every order's `charge_rules`, and that every `platform.users` row that is not disabled has one Better Auth user with the same id (and the reverse).
5. Copy the public listing images to R2 (done ahead; a last pass for anything new).
6. Turn the switches on in both Netlify sites' environment variables and deploy.
7. Smoke test behind the maintenance page: sign in by each method, one staff booking, one online hold and its expiry by the sweep, one photo upload; a signed-out page that reads shop data (the anon token); one of the 14 price-writing functions called with a user's own token answers `42501`; `cron.job_run_details` showing the minute sweep running on live.
8. Mark says go; the maintenance page comes down. **Everyone signs in again once**: sessions do not move. Passwords do.

### 7.7 Rollback of the cutover

- **Supabase is left exactly as it was at step 1**, running and unwritten, for 30 days.
- **Before the maintenance page comes down**, rollback is: switches off and publish the previous deploy (Netlify keeps it). Nothing is lost, because nothing was written.
- **After it comes down, the point of no return is the first real booking or payment on Neon.** From then a rollback loses what was written since, unless it is copied back by hand. So the smoke test in step 7 must be complete, and the first day is watched: if something is wrong, the maintenance page goes back up first, and the choice is fix forward or copy back the few rows by hand.
- Because the move happens before BSR is live, there should be no real bookings yet, and rollback stays free for as long as Supabase is kept.
- **Rolling back keeps live's converged schema.** Since D1's push, live on Supabase already runs PRs 2a and 2b (`app_uid()`/`app_role()` everywhere, `platform.users` fed by the four triggers), tested equal to the old behaviour; a rollback returns to that, not to the schema of before stage 2.

### 7.8 Stage 11: go-live preparation

Decided 19 Nov 2026: **Netlify Pro is not taken during the build.** Functions stay in US East until then, and the tests keep their longer waits for previews.

The last step of the build, just before go-live:

1. Upgrade the Netlify team to Pro ($20 a month on 19 Nov 2026).
2. Set both sites' function region to Singapore (`sin`) in the Functions settings, and redeploy both. Old deploys keep their old region.
3. Measure the spike's three calls again (product list, `pricing_inputs`, `reserve`), from Singapore, against the live Neon project, and write the numbers beside the spike's. Expect them to be far lower than the spike's: the calls no longer cross to Singapore and back.
4. **Watch live's first request after a long quiet spell** (the first of the morning, Bangkok time), end to end from a Netlify function in Singapore, on several mornings. The spike could not measure this cleanly: its one long-idle reading (8 h 20 min, 3,651 ms) was spoiled by the measuring computer, and its 4 h 45 min reading (1,180 ms) showed no cost of idleness. The line (spike point 18): **no slower than a new connection to a database in use**, measured the same way the same day. A Netlify function instance that has been idle starts cold itself; tell the two apart (function cold start against the database call). If the line fails, look at Neon's compute settings first.
5. Check that nothing relied on the slow path: test timeouts, the 8-second statement timeout and the 6-second lock timeout are unchanged; the Playwright waits for previews can come down.

It is independent of the Neon cutover and comes after it. **Rollback:** set the region back to the default and redeploy.

## 8. Still open

Decided on 19 Nov 2026: the seventeen rows under the Summary, Mark's answers to this section's earlier questions among them (13 to 17). **Refreshed 7 Dec 2026** (§8a says what changed), then **decided in part by Mark on 7 Dec 2026** (D1 to D7 under the Summary). Done since 25 Nov: **stage 0** (`app_uid()` and `app_role()` exist and read `request.jwt.claims`, migration `20261123000100`; every function written since calls them) and **stage 4a** (`exactlyOne()` and `atMostOne()` in `@mango/db/rows`; ESLint refuses `.single()` and `.maybeSingle()` outside `packages/db`; PROGRESS "One-row reads counted by us", 23 Nov 2026).

| # | Point | Status (7 Dec 2026) | Needed by |
| --- | --- | --- | --- |
| 11 | Two schema histories while both stacks run | **Decided: (d) converge Supabase first**, then write once and compare in CI (§8a point 11). Live brought up to `main` before the cutover (D1) | Stage 2 (PR 2a) |
| 4 | Our own users table (spike point 3) | **Decided: `platform.users`**, owned by the platform, no API grant (D2); the link in the session-create before-hook (D3); disable, never delete (D4). Built on Supabase first (PR 2b) | Stage 2 |
| 7 | The service path, and the price-writing functions behind a server-only login (Mark, 1 Dec 2026) | **Decided: the 14 functions (13 when decided, plus CR3b's `change_late_charge`) revoked from `authenticated` on Neon only (D5)**, through `platform_server`, never treated as `service_role`. **Decided (Mark, 10 Dec 2026; K10, K11): (a) a server-signed 60-second `service_role` token for service code, a direct connection for scripts only, which never hold a signing key** (§8b.6) | Stage 2's bootstrap; callers in stage 5 |
| 1 | Migration tool (decision 9) | **Decided: `pg` may be added (D6).** Recommended (b), our own runner with the guarantees in §8a point 1 | Stage 2 (PR 2c) |
| 9 | The local stack's database image | **Decided: our own image built in CI (D6)** | Stage 2 (PR 2d) |
| 5 | Where the `role: anon` token is signed and how long it lives (spike point 5) | **Decided (Mark, 10 Dec 2026; K3, K4): signed on the server when needed, 10 minutes, no long-lived token and none in a browser** (§8b.4). This changed the earlier lean | Stage 5 |
| 10, 12 | One key for both apps; the session check per request | **Decided (Mark, 10 Dec 2026; K1, K2, K5, K6): one key we own per environment, which Better Auth never holds; Better Auth's cookie cache, 5 minutes; tokens of 60 s** (§8b.3, §8b.5, §8b.7) | Stages 4, 5 |
| 8 | Generated types | Open. Recommended: keep the CLI pinned at 2.x | Stage 2 |
| 2 | Staging once the move is done | Open. Recommended: (a) Neon Free until it annoys | After stage 8 |
| 3 | Neon plan for live later | Open. Recommended: (a) Launch until a shop asks for an uptime promise in writing | When a shop asks |
| 18 | **Text order on Neon** (PR 2e, 8 Dec 2026): Neon's stated default is libc `C.UTF-8` (byte order); staging is ICU `en-US` (read 8 Dec 2026), and so is live (read 10 Dec 2026). Below: every place where the database's own text order reaches a person or decides which rows come back | **DECIDED (Mark, 10 Dec 2026): ICU `en-US`.** Neon's app database is created with ICU `en-US` from `template0`, like staging and live; the local image and CI are ICU `en-US` too, held on ICU 72 to match Neon (below, "Point 18 decided"). Option (b), sorting in the app with `Intl.Collator`, can still follow later place by place for shops in other languages | Stages 2, 7 and 8 |

**Point 18 decided (Mark, 10 Dec 2026): ICU `en-US` everywhere.** Neon's app database is ICU `en-US`, as staging and live are; the local image and CI follow (branch `platform/neon-icu-provider`). Live's row was read on 10 Dec 2026 by the coordinator, read-only (S1 settled). The local image is built on `postgres:17-bookworm` **on purpose**: its ICU is libicu 72, the same Unicode and collation version as Neon. Debian trixie's ICU (libicu 76, Unicode 16.0, `153.128`), tried first, differed from staging in 8 letters, 9 symbols, `upper()`, `lower()` and `initcap()` on 5 letters each, and 1,325 places in the sort order. **Any change of the image's base must run the sweep below against staging again, before merge**, and the result must equal Neon's against staging (S2).

| | Local stack and CI (bookworm) | Supabase staging | Supabase live | Neon (ICU database, S2) | Supabase CLI stack (local and CI old stack) |
| --- | --- | --- | --- | --- | --- |
| Postgres | 17.12 | 17.11 | 17.11 | 17.12 | 17.11 (`supabase/postgres:17.11.0.004`, CLI 2.121.0) |
| `datlocprovider`, `datlocale` | `i`, `en-US` | `i`, `en-US` | `i`, `en-US` | `i`, `en-US` | `i`, `en-US` |
| `datcollate`, `datctype` | `en_US.UTF-8`, `en_US.UTF-8` | `en_US.UTF-8`, `en_US.UTF-8` | `en_US.UTF-8`, `en_US.UTF-8` | `C.UTF-8`, `C.UTF-8` | `en_US.UTF-8`, `en_US.UTF-8` |
| ICU (`icu_unicode_version()`) | Unicode 15.0 (libicu 72.1) | Unicode 15.1 | not read | Unicode 15.0 | not read |
| `datcollversion` | `153.120` (`postgres`, `template1`; `template0` none) | `153.121` | `153.121` | `153.120` | `153.121` (`postgres`; read 10 Dec 2026) |
| `en-US-x-icu` `collversion` | `153.120` | `153.121` | `153.121` | `153.120` | not read |

The sweep (10 Dec 2026): the local image's `postgres` database against staging (SELECTs only, in read-only transactions, the address checked first to name `qafhmdxsodeqkeznafaq`), every code point from U+0001 to U+FFFD (surrogates left out, 63,485), each class, `upper()`, `lower()` and `initcap()`, and the order of every character alone and between `a` and `b`. The same as Neon against staging (S2, below), code point for code point:

| Check | Local (bookworm) against staging |
| --- | --- |
| `[[:space:]]`, `\s`, `\S`, `[^[:space:]]` | 0: the same 29 |
| `[[:upper:]]` (1,127), `[[:lower:]]` (1,445), `[[:alpha:]]` (48,965), `[[:alnum:]]` (49,335), `\w`, `\W`, `[[:digit:]]` and `\d` (370), `\D`, `[[:punct:]]` (625), `[[:cntrl:]]` (64), `[[:blank:]]` (2), `[[:xdigit:]]` (22) | 0 |
| `[[:print:]]`, `[[:graph:]]` | 5 each, as S2: U+2FFC, U+2FFD, U+2FFE, U+2FFF and U+31EF are printable and graphic on staging only |
| `upper()` (1,265 change), `lower()` (1,173), `initcap()` (1,191) | 0 |
| Sort order | 44 characters take another place, the same 44 alone and between `a` and `b`: U+05F3 ׳, U+05F4 ״, U+20A7 ₧, U+2FFC to U+2FFF, U+31EF, and 36 CJK ideographs: U+44F1, U+451D, U+453C, U+4542, U+4544, U+4545, U+4560, U+457D, U+457F, U+4F64 佤, U+503B 倻, U+50F7 僷, U+53AF 厯, U+5645, U+56D8, U+5815, U+5F6A, U+5FA4, U+616D, U+641C, U+6452, U+6E81, U+715B, U+732B, U+7DD0, U+836B, U+84E5, U+87D7, U+8801, U+968F, U+9819, U+9943, U+9F21, U+9F62, U+FA8E, U+FA8F. Latin and Thai keep the same order |

**What stays as it is:** the POSIX-class rule and the seven pinned uses (below), because ICU versions still differ between hosts (Neon and local `153.120`, staging and live `153.121`); `norm()` and every index. On Neon the app database's three `norm()` indexes are built by ICU `en-US` at the copy, with the same classes and case functions as staging.

**Point 18 in detail: where the database's text order shows** (PR 2e). Under ICU `en-US`, lower and upper case sort together and accents and Thai vowels sort by letter, as a person reads them: `anna < Bob < Émile < mark < Zoe < กานต์ < เก่ง < ขวัญ`. Under `C.UTF-8` the order is by bytes: every capital before every small letter, accented letters after `z`, and Thai by its first character, which may be a leading vowel: `Bob < Zoe < anna < mark < Émile < กานต์ < ขวัญ < เก่ง`. Nothing below changes in this PR. Each line says what would look different on Neon with `C.UTF-8`.

*The app, `.order()` on a text column the code does not sort again:*

- `apps/platform/app/[tenant]/new-order/actions.ts` (customer search, `customers.full_name`, **`.limit(8)` follows**): which 8 customers are offered can change, as well as their order.
- `apps/platform/app/[tenant]/new-order/page.tsx` (`units.plate`): the unit picker's order.
- `apps/platform/lib/new-order-data.ts` (locations by `name`; products by `type`, then `name`): the place and product lists in New order.
- `apps/platform/lib/booking-rules-data.ts` (locations and products by `name`): Settings › Booking rules.
- `apps/platform/lib/order-list-data.ts` (locations by `name`): the order list's place filter.
- `apps/platform/lib/fleet-data.ts` (catalog by `make` and `model`; locations, products by `name`; units by `plate` and by `label`): the fleet lists and pickers.
- `apps/platform/lib/coupons-data.ts` (coupons by `code`, **`.limit(1000)` follows**, so past 1,000 coupons which ones are loaded can change; products by `name`): Settings › Coupons.
- `apps/platform/lib/extras-data.ts` (products by `name`): the extras picker.
- `apps/platform/lib/pricing-data.ts` (price lists and tax profiles by `name`; each list's products are sorted again in code): Settings › Pricing.
- `apps/platform/lib/settings-data.ts` (tax profiles by `name`; seasons by `starts_on`, then `name`; products by `name`, partly sorted again in code): Settings.
- `apps/marketplace/app/admin/catalog/page.tsx` and `app/vendor/fleet/new/page.tsx` (`bike_catalog` by `make`, `model`): the catalog lists.
- `apps/marketplace/lib/data/current-db.ts` (shops by `name`, **`.limit(6)` follows**): which 6 shops are shown can change.
- `apps/marketplace/app/admin/shops/page.tsx` sorts again with `localeCompare`: no change. The `.order("role")` calls sort an enum: no change.

*Functions with `order by` on a name, plate, label or email:*

- `platform.timeline()` (`p.name`, `u.plate`, `u.label` after `sort_position`): the unit timeline's rows.
- `platform.tenant_members()` (`coalesce(p.name, u.email)` after the role): Settings › Team.
- `platform_private.reservation_units()` (`u.plate`, `u.label`): the order of an order's units in its answer.
- `platform.move_product()` (`lower(p.name)` after `sort_position`): the positions given when products are reordered.
- `platform_private.queue_due_messages()` (`product_name`, `plate`): the order of items in a queued message.
- `platform_private.queue_renewal_notifications()` (`plate` after `expires_at`): the order of items in a renewal message.
- `platform_private.rentals_past_end()` (**`order by u.plate limit 1`**): which plate is named for a rental with several units.
- `platform.claim_outbox_messages()` (`email`): the order of recipients.
- `platform.report_gear_problem()` (`u.label`): the order of labels in its answer.
- `public.station_list()` (`name_en`): the stations list.

*Option (a) in more detail: the Neon database itself made with ICU `en-US`* (Coordinator 9, 8 Dec 2026). Instead of sorting in the app, the Neon database is created with `CREATE DATABASE … LOCALE_PROVIDER icu ICU_LOCALE 'en-US' TEMPLATE template0`, so every list above keeps today's order and no screen changes. The local stack stays on `C.UTF-8` for PR 2e (Neon's stated default, so the tests see what a plain Neon database would). Three questions for **PR 2f to try on the Neon branch**, before anything is decided:
1. **Does the Data API work on a database made that way?** It is enabled per database; check that it can be switched on for one we create, and that a `select` through it answers.
2. **May the owner role create it?** Neon's `neondb_owner` has `CREATEDB`; check that it can create a database with the ICU provider (and `TEMPLATE template0`), or whether it must be made in the console or through the API.
3. **What must `cron.database_name` then be?** pg_cron runs its jobs in one database, named by `cron.database_name` (set by Neon, not by us). If our database is not the default `neondb`, check whether Neon lets that setting name it, or whether the jobs must be scheduled with `cron.schedule_in_database()`.

*What PR 2f found on the Neon branch (9 Dec 2026; facts only, no option chosen):*

1. **Yes, the Data API serves it.** `mw_icu`, made as below, took the Data API's `POST` (201, 14 s) and answered a `select … order=name` as `authenticated` at the first try, in ICU order (`anna, Bob, Émile, mark, Zoe, zoë`). Its `pg_database` row: `datlocprovider` `i`, `datlocale` `en-US`, `datcollate` and `datctype` `C.UTF-8` (staging's are `en_US.UTF-8`; with the ICU provider they decide little). Inside it the order, `upper('ß')` = `SS`, `[[:space:]]` on U+00A0 and U+001C, and `[[:digit:]]` on Thai ๑ all answered as on staging.
2. **Yes, the owner role may create it.** As `neondb_owner` (`CREATEDB`), `create database mw_icu locale_provider icu icu_locale 'en-US' template template0` succeeded; the database is owned by `neondb_owner`. Neon offers 807 ICU collations, `en-US-x-icu` among them. Neon's own databases and both templates are builtin `C.UTF-8`.
3. **`cron.database_name` must name that database.** It reads `postgres` (source `default`, context `postmaster`: only a restart applies a change). `create extension pg_cron` in another database answers `can only create extension in database postgres`, and in `postgres` the owner role is refused (`42501`), so pg_cron can run only in the database the setting names. Neon's pg_cron page (read 9 Dec 2026) says the setting is changed with `PATCH /projects/{p}/endpoints/{e}` and `{"endpoint": {"settings": {"pg_settings": {"cron.database_name": "…"}}}}`, then a restart of the compute (it drops connections), and that `cron.schedule_in_database()` is not supported on Neon. Not tried on the branch: it changes the project's compute settings. The same is true of `neondb` (the setting would have to name `neondb` too), so this is stage 7's step whichever provider is chosen.


*ICU on Neon against staging (PR 2f follow-up, 10 Dec 2026; Fable's S2).* A throwaway `mw_icu` on the Neon branch, made as in 1 above, and staging (SELECTs only, in read-only transactions, the address checked first to name `qafhmdxsodeqkeznafaq`), through the same sweep as the table below: every code point from U+0001 to U+FFFD (surrogates left out, 63,485), each regular-expression class, `upper()`, `lower()` and `initcap()`, and the order of every character alone and between `a` and `b`. `mw_icu` was dropped after.

| | Neon, ICU database | Supabase staging |
| --- | --- | --- |
| Postgres | 17.12 | 17.11 |
| ICU (`icu_unicode_version()`) | Unicode 15.0 | Unicode 15.1 |
| `pg_database.datcollversion` (`en-US`) | `153.120` | `153.121` |
| `en-US-x-icu`: `collversion`, `pg_collation_actual_version()` | `153.120`, `153.120` | `153.121`, `153.121` |
| `datcollate`, `datctype` | `C.UTF-8`, `C.UTF-8` | `en_US.UTF-8`, `en_US.UTF-8` |

| Check | Code points that differ |
| --- | --- |
| `[[:space:]]`, `\s` | 0: the same 29 on both |
| `[[:upper:]]`, `[[:lower:]]`, `[[:alpha:]]`, `[[:alnum:]]`, `\w`, `[[:digit:]]`, `\d`, `[[:punct:]]`, `[[:cntrl:]]`, `[[:blank:]]`, `[[:xdigit:]]` | 0 |
| `[[:print:]]`, `[[:graph:]]` | 5 each: U+2FFC to U+2FFF and U+31EF, added in Unicode 15.1, are printable on staging only |
| `upper()`, `lower()`, `initcap()` | 0 |
| Sort order | 44 characters take another place (the same 44 alone and between `a` and `b`): Hebrew geresh and gershayim (׳ ״), the peseta sign (₧) and CJK ideographs (佤 倻 僷 厯 …). None in Latin, Thai or the digits |

So an ICU database on Neon answers as staging does for every class and case function the schema uses; it differs by one minor ICU version, in order for 44 rare characters and in five code points of Unicode 15.1.

*ICU's standing cost, and builtin's lack of one* (Fable's S3). An ICU database records the collation version it was made with (`datcollversion`). When Neon's image moves to another ICU version (as 153.120 against Supabase's 153.121 already shows the two hosts differ), Postgres warns of a **collation version mismatch**, and every index on text whose order ICU decides (the unique name indexes, `norm()`'s three, any `order by` index) must be rebuilt (`reindex`) before `alter database … refresh collation version` records the new one; until then an index may be out of order. That is a step for every image upgrade, on Neon's timing, not ours. **The builtin provider has no such cost**: `C.UTF-8` sorts by code point, which never changes, and its character classes change only with Postgres' own Unicode tables, at a major version.

**A database's provider cannot be changed in place.** Choosing ICU after the cutover, or leaving it, means **a new database and another copy**, not a `reindex`.

**Rewriting `norm()` to name its spaces** (as `save_customer()` now does) is not a plain `create or replace`: two names that were distinct may become equal. It needs, first, a check for names that would then be duplicates (per shop, as each index's key is), and then a `reindex` of its three unique indexes (`products_name_idx`, `products_own_make_model_idx`, `units_label_idx`) with the lock a reindex takes (`share` on the table, so writes wait), in the CLAUDE.md lock order.

*Further uses of the provider's case rules.* `platform.customers.email` is `extensions.citext`, which compares by the provider's `lower()`, so which emails count as equal follows the provider (`İ` lowers to `i` on builtin, `i̇` on ICU). `platform.order_list()` searches names, plates and unit labels with `ilike`, which folds case by the provider too.

*Smaller gaps in the class check, recorded for when point 18 is settled* (Fable's lows on PR 169; the check, `posix-classes.mts`, does not see them today):

- function bodies written `begin atomic` (SQL-standard bodies: `prosrc` is empty; the body is in `prosqlbody`);
- index expressions, views, policies, column defaults and trigger conditions are not read (PR 2f found no class in any of them, by hand);
- the word-boundary escapes `\m`, `\M`, `\y`, `\Y`, and `[[:<:]]`, `[[:>:]]`, which follow the provider's idea of a word character;
- equivalence classes `[[=x=]]` and collating elements `[[.x.]]`;
- case-insensitive matching (`~*`, `ilike`, `citext`), which folds case by the provider;
- the file check's comment scanner reads `E'…'` strings and dollar quotes simply, so `E'\''`, a `--` or `/*` inside a dollar-quoted string, or a class built from pieces (`'[[:' || 'space:]]'`) passes it.

**Mark decides after 2f, before stage 8.**

*Neon's `C.UTF-8` is the builtin provider, not libc, and staging is ICU* (PR 2f, read 9 Dec 2026; staging read with SELECTs only). Three providers answer differently:

| | Local stack and CI (PR 2e) | Neon (every database) | Supabase staging (and live) |
| --- | --- | --- | --- |
| `datlocprovider` | `c` (libc) | `b` (builtin) | `i` (ICU) |
| `datcollate`, `datctype` | `C.UTF-8`, `C.UTF-8` | `C.UTF-8`, `C.UTF-8` | `en_US.UTF-8`, `en_US.UTF-8` |
| `datlocale` | none | `C.UTF-8` | `en-US` |
| Postgres | 17.12 | 17.12 | 17.11 |

Every code point from U+0001 to U+FFFD (surrogates left out, 63,485 in all) through each regular-expression class and the three case functions, one character at a time. The number is how many code points answer differently between the two named:

| Check | Local vs Neon | Staging vs local | Staging vs Neon | Which way, with examples |
| --- | --- | --- | --- | --- |
| `[[:space:]]`, `\s`, `[^[:space:]]`, `\S` | 4 | 8 | 4 | Local matches 21, Neon 25, staging 29 (lists below) |
| `[[:upper:]]` | 36 | 78 | 42 | Titlecase letters (ǅ ǈ ǋ ǲ, Greek ᾈ…) are upper only locally; Roman numerals (Ⅰ Ⅱ…) are upper on Neon and local, not on staging |
| `[[:lower:]]` | 7 | 201 | 194 | ª, º and modifier letters (ʰ ʱ…) are lower on Neon and local, not staging; titlecase letters lower only locally |
| `[[:alpha:]]` | 402 | 1,317 | 915 | Digits of other scripts (**Thai ๐ to ๙**, Lao, Indic…) are letters only locally; combining marks (U+0345, Hebrew points) letters on Neon and local, not staging |
| `[[:alnum:]]` | 402 | 957 | 1,275 | As `[[:alpha:]]`, with staging's `[[:digit:]]` below: only `[0-9]` answers the same on all three providers |
| `[[:digit:]]`, `\d` | 0 | 360 | 360 | Staging counts the digits of other scripts (Arabic-Indic ٠ to ٩, Devanagari, **Thai ๐ to ๙**…); local and Neon only 0 to 9. Only `[0-9]` is the same on all three |
| `\w`, `[[:alnum:]_]` | 402 | 957 | 1,275 | As `[[:alnum:]]`: `\w` is `[[:alnum:]_]` on every provider |
| `[[:punct:]]` | 7,261 | 11,058 | 3,797 | Local counts the private-use area (U+E000 to U+F8FF); staging does not count `$ + < = > ^` and other symbols, which local and Neon do |
| `[[:print:]]` | 17 | 6,462 | 6,445 | Staging leaves out the private-use area and format characters (U+00AD, U+0600…); local counts newer letters Neon does not |
| `[[:graph:]]` | 20 | 63 | 43 | Mostly format characters; U+00A0 is graphic only locally |
| `[[:cntrl:]]`, `[[:blank:]]`, `[[:xdigit:]]` | 0 | 0 | 0 | |
| `upper()` | 5 | 107 | 102 | Staging uses full case mapping: `ß` → `SS`, `ŉ` → `ʼN`, `ǰ` → `J̌`; local and Neon keep them. Local alone upper-cases five newer letters (ƛ, ɤ, ᲊ, ꟍ, ꟛ) |
| `lower()` | 5 | 6 | 1 | `İ` → `i̇` (i and a combining dot) on staging, `i` on local and Neon; local alone lower-cases the five newer capitals |
| `initcap()` | 5 | 112 | 107 | Staging title-cases digraphs (`ǆ` → `ǅ`) and `ß` → `Ss`; local and Neon upper-case them (`Ǆ`, `ß`) |

`[[:space:]]` (and `\s`) match, exactly:

- **Local:** U+0009 to U+000D, U+0020, U+1680, U+2000 to U+2006, U+2008 to U+200A, U+2028, U+2029, U+205F, U+3000 (21).
- **Neon:** the local 21, and U+0085 (next line), U+00A0 (no-break space), U+2007 (figure space), U+202F (narrow no-break space) (25).
- **Staging:** Neon's 25, and U+001C to U+001F (the four information separators) (29).

The sort order of the 15 words checked in PR 2f (`1a < Ab < Bob < … < กานต์ < ขวัญ < เก่ง`) is the same on local and Neon: both are code-point order. Staging sorts by ICU `en-US`, which is the question of point 18 above.

**What reaches the schema today** (every function body and constraint in the database, read on the local stack; views, indexes, column defaults, policies, triggers and domains hold none):

- `platform.save_customer()`: `[[:space:]]` in the phone cleaner (twice) and in the email check (three times). **A phone typed with no-break spaces was stored as `+66812345678` on staging and Neon but as typed on the local stack**, and an email with U+00A0 inside was refused on staging and stored locally. Fixed by `20261220000200_platform_save_customer_spaces.sql` (PR 2f; waits for Mark's "push to staging"): the five uses name staging's 29 spaces, on every provider, so live keeps what it does today.
- `platform.customers`' `customers_email_check` constraint: `[^@[:space:]]`. An email with U+0085, U+00A0, U+2007 or U+202F inside passes it locally, U+001C to U+001F pass it on Neon and locally; `save_customer()` refuses all 29 before the row is written.
- `platform_private.norm()`: `\s+`, in the names of products, makes, models and unit labels. **It is inside three unique indexes** (`products_name_idx`, `products_own_make_model_idx`, `units_label_idx`) and the make-and-model match, and each provider takes out a different set of spaces.
- `platform.order_list()`: `\D` in the phone search. ICU keeps other-script digits (Thai ๐ to ๙) where libc and builtin drop them.
- `platform.revert_return()` (`^-?\d+$`) and `platform_private.edit_charges()` (`^\d{4}-`): ICU also takes other-script digits, which the cast after each refuses.
- `platform.platform_open_policies()`: `[\s()]` over policy text (a check on the schema, no data).
- `public.check_shop_links()`: `[[:cntrl:]]` (the same 64 code points on all three).
- `lower()` in the unique indexes on location, price-template and tax-profile names and on plates, in `norm()` and a slug maker; `upper()` on order codes and nationality. ICU's full case mapping (`ß` → `SS`, `İ` → `i̇`) and the five newer letters differ.

**No migration after the baseline, no Neon-only step and no function body or constraint in the database may use a POSIX class (`[[:digit:]]` included) or `\s \S \w \W \d \D`, because ICU versions differ between hosts** (Neon and the local stack `153.120`, staging and live `153.121`; Mark, 10 Dec 2026). Name the characters instead: **only `[0-9]` answers the same on all three providers** for digits, and an explicit list for spaces, as `save_customer()` does. The baseline's own uses above, `save_customer()` apart, are an exact allow-list: each function pinned to the md5 of its body, the constraint to its printed definition, so a new class inside an allowed object still fails (`packages/db/baseline/posix-classes.mts`; checked over the files by `posix-classes.test.mts` and over the database by `neon-only.stack.test.mts`, with a self-test). `neon.proof.test.mts` keeps Neon's answers, so a run against Neon shows the differences as long as they last.

**For stage 8's copy (Mark, 9 Dec 2026).** `norm()` is in three unique indexes and `customers_email_check` is checked again on every row the copy writes; staging's (and live's) `[[:space:]]` and `\s` match U+001C to U+001F where Neon's builtin does not, and the providers differ on the other code points in the table above. So **before the stage 8 copy, a read-only check on live** looks for rows whose `norm()` inputs (`products.name`, `make`, `model`, `units.label`) or `customers.email` hold any code point where the providers differ, and, for the `lower()` indexes, any of the letters whose case mapping differs; **if any exist, Mark decides before copying.** What can go wrong depends on the provider chosen:

- **Builtin `C.UTF-8`:** Neon's spaces are a part of staging's, so `norm()` takes out fewer characters there: two names distinct on live stay distinct, and every email `customers_email_check` accepts on live it accepts on Neon. Only `lower()` can make two rows collide, and only through `İ` (U+0130), which builtin lowers to `i` and ICU to `i̇`: the check then is for names, plates and `citext` emails holding `İ`.
- **ICU `en-US`:** the same classes and case functions as staging (above); only 44 rare characters sort differently, which changes no unique key.

**Point 18's choice of provider must also say how `norm()`'s three indexes are built.** On the copy they are built anew by the new database's provider. **A database's provider cannot be changed in place**: a later change of provider means a new database and another copy, not a `reindex`.

**An input to point 18 (Mark, 9 Dec 2026): whichever provider is chosen for Neon's databases (ICU `en-US`, or Neon's builtin `C.UTF-8`), the local image and CI follow it, in one later PR.** Done in `platform/neon-icu-provider` (10 Dec 2026): the image is ICU `en-US` on bookworm (point 18 decided, above).

`public.shop_numbers_readable()` still calls `auth.role()` directly (PR 57, `20261120000100`); it is §8a point 6, re-pointed with the rest by point 11 (d).

**Before any move to Postgres 18: the refusal code of a `restrict` key** (PR 2e, 8 Dec 2026). Postgres 18 reports a refusal by an `on delete restrict` (or `on update restrict`) key as **23001** (`restrict_violation`), not 23503 (`foreign_key_violation`); a `no action` key still reports 23503. Seven of ours are `restrict` on delete today (read on the new stack, 8 Dec 2026): `public.bookings.bookings_customer_id_fkey` and `platform.audit_events.audit_events_tenant_id_fkey`, which the delete feeder and `deleteTenant()`-style deletes meet, and `bookings_shop_id_fkey`, `bookings_bike_model_id_fkey`, `booking_events_booking_id_fkey`, `bike_models_catalog_id_fkey` and `platform.products.products_catalog_id_fkey`. The code that reads such a refusal looks for 23503: the delete feeder `platform_private.handle_auth_user_deleted()` (`exception when foreign_key_violation`, so on 18 a customer with a booking would be refused instead of wiped), other migrations' `foreign_key_violation` handlers, and the platform's `lib/fleet.ts`, `lib/product-delete.ts`, `lib/tenant-settings.ts` and their actions. Supabase and the new stack are both on Postgres 17, and Neon's databases will be made on 17, so nothing changes now. **Before any move to 18, on either side:** list every `restrict` key (`select conrelid::regclass, conname from pg_constraint where contype = 'f' and 'r' in (confdeltype, confupdtype)`) and every place that checks for 23503 or `foreign_key_violation` (SQL and both apps), and change each key to `no action` or each check to accept 23001 too. `20261219000200` chose `no action` for `booking_events.actor_id` for this reason.

**Also to do in the move: where a price is trusted** (Mark, 1 Dec 2026; Phase 3 stage 5, PR 100; `docs/phase-3-plan.md` §14). Until the move it is a known limit: the server prices every charge from the database's own inputs and no screen sends an amount, but a staff member who calls the API directly with their own sign-in can still send any price (and a late charge of 1 minor unit, which sidesteps `staff_can_waive_late_charge`), because the database cannot price. At the move:

- **The functions that write prices are callable only through a server-only database login**, never by a signed-in user directly: the order functions that take charges (`create_order`, `hold_order`, `reserve_order` with charges), `save_order`, `add_to_order`, `change_rental_dates`, `cancel_rental`, and the return's late charge. Signed-in users keep the functions that write no amount. **Decided 7 Dec 2026 (D5):** the revoke from `authenticated` is Neon-only and covers all **13** functions on today's `main`: these 8, plus `extend_rental`, `swap_rental_unit`, `return_early`, `edit_return_time` and `swap_order_coupon`. **A 14th, `change_late_charge`, was added by charge rules CR3b (7 Dec 2026, after the decision): it takes a late charge from the caller exactly as `edit_return_time` does, so it is on the list.** The payment functions stay on the user's own token. How: §8a point 7.
- **The screens never send a price**: they send what was chosen, and the server prices it (`@mango/core`'s `quote()`).
- **Every charge records who wrote it**: a `created_by` on `platform.order_charges`, the platform's own caller id (today only the call's `audit_events.actor` says who made each change).

## 8a. Open points: options and recommendations (prep for Fable design review)

**First written 25 Nov 2026** from `main` at `25a82df` (71 migrations). **Refreshed 7 Dec 2026** from `main` at `da81560` (PR 144 merged; **87 migrations**). Docs only: nothing was run against a database, nothing was built, and no Neon, Supabase, Netlify or provider console was opened. Vendor pages were read on 7 Dec 2026; each check below gives its page. **Updated the same day after the Fable design review (at `faa335b`) and Mark's decisions D1 to D7** (under the Summary). What is decided says so, with the date; everything else is a proposal for Mark.

**Where the points come from.** §8's rows 1 to 5 are points 1 to 5; points 6 to 12 were added on 25 Nov 2026 (marked **[added in §8a]**). All 18 spike points still have a stage (§7.0); only spike points 3, 5, 10 and 17 leave a choice, and they are in points 4, 5, 1 and 2.

**Labels used below.** *Proven by documentation*: the vendor's own page says so (link and date given). *Contradicted*: the page says otherwise. *Needs a trial*: the page does not settle it, or only a run can (a trial item is never marked proven, even where the docs make it likely). *Spike*: measured in the spike (`neon-spike.md`). *(inference)*: my reading, not checked.

**The limits every recommendation keeps to** (Mark's): one database for the platform and Moto Mangos; LINE and Google sign-in; private files only in each shop's Google Drive (decision 49); live (`mfaqydyoweerlqsgwnay`) untouched until the cutover, **except that it is brought up to `main`, 2a and 2b included, by the normal push at least two weeks before the cutover, on Mark's word "publish" (D1, 7 Dec 2026)**; Netlify Personal until go-live; a slight cold start after a quiet spell is acceptable and no other performance loss is; free tiers until the product proves itself; risky code (migrations, RLS, money, availability, locks) is built on Opus and gets an independent Fable review before merge (Mark, 30 Nov 2026).

### 8a.0 Already decided or reviewed since 25 Nov 2026

As first written: none of the twelve points had been decided, and none had had its Fable design review. **Since then (7 Dec 2026): the review is done and Mark decided points 11, 4, 7 (the revoke), 1 (the dependency) and 9 (D1 to D7).** Before that, four had moved:

| Point | What happened | Where |
| --- | --- | --- |
| 7 | **The requirement grew:** Mark decided on 1 Dec 2026 that the price-writing functions are callable only through a server-only database login at the move. And 3M's Q12 (decided 5 Dec 2026) says the marketplace reaches `marketplace_api` "the way §8a point 7 settles", the same for both apps: 3M depends on this point, it does not decide it | §8 above; PROGRESS, Phase 3 stage 5 "Decisions the plan did not settle" 1; `docs/phase-3m-plan.md` §1.3 Q12, §6 |
| 11 | **Option (a) is in use as a working rule, not decided:** the charge-rules plan (draft 7, after Fable's re-check) writes its migration "once so it loads on both Supabase and Neon (§8a item 11, option a)", and `20261214000100` says "Written once for Supabase and Neon (no auth.* object)". `3m-open-points.md` assumes tables made after the move go into one history only | `docs/platform/charge-rules-plan.md` §8; `20261214000100_platform_charge_rules.sql` header; `docs/platform/3m-open-points.md` |
| 4 | **Assumed by later plans:** `3m-open-points.md` points `customers.marketplace_account_id` at "the users table chosen in §8a point 4 (recommended `public.users`)" (changed to `platform.users` on 7 Dec 2026, D2), as a plain id; Phase 3 stage 2a left its "who" columns as plain ids until that table exists | `docs/platform/3m-open-points.md`; PROGRESS, stage 2a "Differed from the plan" |
| 6 | **Not done:** `caller-functions.test.ts` still reads only `platform` and `platform_private` (15 functions, 4 defaults, 1 policy pinned) | `apps/platform/tests/db/caller-functions.test.ts` |

### 8a.1 What stage 2 must handle on today's `main` (recount, 7 Dec 2026)

The plan's earlier figures (§1, §7.0, §7.5 stage 2: "58 `auth.uid()`, 16 `auth.role()`, 13 `auth.users`", "three migrations check md5s") counted every occurrence in every migration. What stage 2 must rewrite is what is **left in the final schema**: the last definition of each function and policy, after drops and renames.

**Method.** A script (Python, kept out of the repo) replays `supabase/migrations` in name order with SQL comments stripped: it keeps the last `create [or replace] function` per name and argument types (aliases such as `timestamp with time zone` made one), the last `create policy` or `alter policy` per name and table, and removes what `drop function`, `drop policy` and `drop table` remove; `alter … set schema` and `alter function … rename` were followed by hand (three functions moved from `public` to `platform` in `20261110000100`; `units_clamp_model_counts()` was renamed and then dropped in `20261123000100`). Everything else (tables, defaults, triggers) was read with `grep -n` and checked by eye. The platform half agrees exactly with what `caller-functions.test.ts` pins against a live database (15 functions, 4 defaults, 1 policy).

| What | Final schema (to rewrite in stage 2) | Only in superseded definitions (left alone: history) | How counted |
| --- | --- | --- | --- |
| Migrations | **87** (71 on 25 Nov) | | `ls supabase/migrations \| wc -l` |
| `auth.uid()` | **38 uses**: 23 functions (13 in `platform_private`, 10 in `public`) with 24 uses; **4 column defaults** (`created_by` on `unit_blocks`, `stock_movements`, `reservations`; `recorded_by` on `unit_renewals`); **9 policies** with 10 uses (1 on `platform.platform_admins`; 8 in `public`: `profiles` 3, `bookings`, `booking_events`, `reviews` 2, `shop_contacts`; all `to authenticated`; corrected 7 Dec 2026 after the review, the first count misread apostrophes in policy names) | **20 uses** in 11 superseded or dropped definitions | the script; 38 + 20 = 58, the plan's figure |
| `auth.role()` | **6 uses in 4 functions**: `platform.availability()`, `platform.booking_inputs()`, `platform_private.audit()` (2), `public.shop_numbers_readable()` (2) | **12 uses** in 5 superseded definitions (`reserve()`, `confirm_hold()`, `cancel_reservation()` and two earlier `move_unit()` bodies among them) | the script; plus 3 in comments (21 raw) |
| `auth.users` / `auth.identities` | **13**: **8 foreign keys** (`profiles.id`, `memberships.user_id`, `platform_admins.user_id`, `audit_events.actor`, and the four `created_by`/`recorded_by` above); **3 triggers** (`on_auth_user_created`, `on_auth_user_email_changed` on `auth.users`; `on_auth_identity_created` on `auth.identities`); **2 function reads** (`platform.tenant_members()`, `platform_private.unit_renewals_set_recorded_by()`) | 1 (`public.tenant_members()`, moved and replaced) | `grep -n 'references auth.users\|auth\.users\|auth\.identities'`; the script for function bodies |
| Plain-id "who" columns that gain a key when the users table exists | Phase 3's `created_by`, `picked_up_by`, `returned_by`, `override_by`, and 3M's `customers.marketplace_account_id` (not recounted one by one) | | PROGRESS, stage 2a; `3m-open-points.md` |
| pg_cron jobs | **5**: `platform-release-expired-holds` (every minute), `platform-renewal-notifications` (:07 hourly), and three order jobs through `platform_private.schedule_order_jobs()` (`20261205000100`: `platform-queue-due-messages` every 5 min, `platform-close-expired-holds-on-orders` 2-59/5, `platform-archive-settled-orders` :37). **3** `create extension pg_cron` blocks, each inside "if pg_cron is available" | | `grep -n 'cron.schedule\|create extension.*pg_cron'` |
| `for role postgres` | **3** lines, all in `20261112000100_platform_no_default_grants.sql` | | `grep -n 'for role postgres'` |
| Migrations that check function bodies by md5 | **18** (3 on 25 Nov): `20261117000200`, `…118000100`, `…119000100`, `…120000100`, `…120000200`, `…123000100`, `…124000100`, `…125000100`, `…201000100`, `…202000100`, `…203000100`, `…205000100`, `…206000100`, `…207000100`, `…208000100`, `…210000100`, `…213000100` (PR 141), `…214000100` (PR 144). About 83 checked bodies over **56 distinct functions** | | `grep -l 'md5(p.prosrc)'`; names from the guard lists |
| **md5-checked functions whose final body names `auth.*`** | **None.** Not one of the 56 is among the **27 functions whose final body names `auth.*`** (the 23 with `auth.uid()`, 3 more with `auth.role()` only, and `platform.tenant_members()`) or the three trigger functions on `auth.users` | | `comm -12` of the two sorted name lists |

What this changes: stage 2 rewrites **27 function bodies (24 of them `security definer`), 9 policies and 4 defaults**, not 74 calls; and because no md5-checked function names `auth.*`, a baseline that rewrites only those leaves every checked body byte for byte as Supabase has it (point 11).

### Summary

| # | Point | Status and recommendation (7 Dec 2026) | Confidence | Trials still needed |
| --- | --- | --- | --- | --- |
| 1 | Migration tool | **`pg` allowed (D6).** Recommended: (b) our own runner with the review's guarantees, ending every run with Neon's documented refresh | Medium-high | Refresh read back; a failed refresh reported; the guarantees' tests |
| 2 | Staging after the move | (a) Neon Free | High | First month under 100 CU-hours |
| 3 | Live plan later | (a) Launch | High | None before go-live |
| 4 | Our own users table | **Decided: `platform.users`, no API grant (D2); link in the session-create before-hook, refusing the session on failure (D3); disable, never delete (D4).** Built on Supabase first (2b) | Medium | Link refused and repaired; placeholder stored as null; delete becomes disable |
| 5 | The `role: anon` token | **Decided (Mark, 10 Dec 2026): §8b.4, option (d)**, signed on the server when needed, 10 minutes. Was: (b) one long-lived token, signed with our own key | Medium | One-key JWKS accepted; expired token refused |
| 6 | `shop_numbers_readable()` and the rest of `public` | Done by point 11 (d) | High | None |
| 7 | Service path, price-writing functions | **Decided: the 14 (13 when decided, plus CR3b's `change_late_charge`) revoked from `authenticated`, Neon-only (D5)**, through `platform_server` (never treated as `service_role`; token 60 s or less, server only). **Decided (Mark, 10 Dec 2026): §8b.6**, a `service_role` token for service code; a direct connection for scripts | Medium | Each of the 13 refuses a mechanic, another shop's member and a non-member through `platform_server` as through their own token; `authenticated` refused on the new stack |
| 8 | Generated types | Keep the CLI, pinned at 2.x now; `--remote=<url>` on v3 | Medium | Gen types against plain Postgres via `--remote` |
| 9 | Local database image | **Decided: our own image in CI (D6)**; bootstrap with schema `extensions` | Medium | Build time in CI |
| 10 | One Better Auth for two apps | **Decided (Mark, 10 Dec 2026): §8b.3, option (b2)**, one user table and one key we own, with no JWT plugin | Medium | Two instances on one set of tables |
| 11 | Two schema histories | **Decided: (d) converge Supabase first**, then (a); live brought up to `main` first (D1) | Medium | Speed benchmark; the comparison job with its allow-list; live diffed against a replay once |
| 12 | Session check per request | **Decided (Mark, 10 Dec 2026): §8b.5, option (a)**, cookie cache of 5 minutes, Data API token signed locally for 60 s | Medium | Page timings with the switch on |

### 1. Migration tool (§8 row 1; decision 9)

**Question.** What applies migrations to Neon (staging, live), the local stack and CI once the Supabase CLI no longer runs the database?

**What we know (unchanged facts in short).** Every run on Neon must end with a schema-cache refresh; `NOTIFY pgrst` did nothing in the spike (spike point 10). History today is `supabase_migrations.schema_migrations` (CLI `^2.121.0`, root `package.json`). The spike's own loader applied 67 migrations and set the Data API's schemas through Neon's API. The baseline is built from the final schema (spike point 14). `pg` is **not** in `package-lock.json` today (searched 7 Dec 2026), so (b) and (c) both need Mark's yes for a dependency; Better Auth's Postgres adapter needs `pg` in stage 4 anyway.

**Documentation checks (read 7 Dec 2026).**

| Item | Result | Source |
| --- | --- | --- |
| Neon has an API call that refreshes the Data API's schema cache | **Proven by documentation.** `PATCH /projects/{project_id}/branches/{branch_id}/data-api/{database_name}` with an empty body; the page says the schema cache "is always refreshed as part of this operation". Also `neon data-api update` and a Console button | https://neon.com/docs/reference/api/dataapi/update-project-branch-data-api.md ; https://neon.com/docs/data-api/get-started |
| The cache refreshes itself on DDL, or `NOTIFY pgrst` works on Neon | **Not stated** by Neon (the get-started page says the cache must be refreshed after changes). The spike's finding stands: it does not | as above |
| Exposed schemas and extra search path are set by API | **Proven by documentation**: the same `PATCH`, `settings.db_schemas`, `settings.db_extra_search_path` | as above |
| The Supabase CLI's `--db-url` survives | **Contradicted.** The CLI reference says the old flags "still work in v3 but are deprecated and removed in v4"; the replacement is `--remote=<ref\|branch\|url>`. v4 exists only as pre-releases (`v4.0.0-next.93`, 7 Dec 2026) | https://supabase.com/docs/reference/cli/supabase-db-push ; https://github.com/supabase/cli/releases |
| Better Auth's tables can be written as plain SQL into our own migration files | **Proven by documentation**: `npx @better-auth/cli generate` writes "an SQL file you can run directly" (Kysely adapter); with a `schemaName` it begins `create schema if not exists` | https://www.better-auth.com/docs/concepts/cli ; https://www.better-auth.com/docs/concepts/database |
| The refresh's own success can be read back by a script | **Needs a trial** (the API returns the Data API's settings; whether a failed refresh is reported is not stated) | |

**Options.** (a) **Supabase CLI** with `--remote=<url>` (v3) plus a separate refresh step: no dependency now, but used outside what it is documented for, deprecated flags, a Supabase tool kept after the move, and a refresh that can be forgotten. (b) **Our own runner**: a short Node script with `pg`, a history table, one transaction per file, a checksum per applied file (an edited applied migration is refused), and the refresh as its last step per target (Neon's `PATCH`, or `NOTIFY pgrst` locally), refusing to report success without it. About one PR. (c) **dbmate, Flyway or Drizzle's migrator**: tested history and locking, but a binary or ORM we do not use, and still a wrapper for the refresh.

**Recommendation: (b). Confidence medium-high (was medium).** **`pg` as a dependency: yes (Mark, 7 Dec 2026, D6).** Why it changed: the one Neon-specific step is now a documented API call, so the runner's hardest part is settled; the CLI's route is now formally deprecated; and Better Auth's schema can be emitted as SQL, so one runner owns every table, Better Auth's included (point 10). Keep `supabase db push` for Supabase staging until stage 10 *(inference: changing a working tool on the old side buys nothing)*. The runner must apply the existing md5-guarded migrations unchanged on the local stack (it never edits a file).

**What the runner guarantees** (the Fable review, 7 Dec 2026; each with a test in PR 2c):

- **One runner at a time:** a session advisory lock taken on the **direct** connection, never the pooled one (a session lock through a transaction-mode pooler is not held).
- **One transaction per file, with its history row inside it**; a file that contains its own `begin` or `commit` is refused.
- **A fresh session per file**, so no setting leaks from one file to the next.
- **Checksums over the bytes as git stores them** (line endings as committed, not as checked out), so an edited applied file is refused on every machine.
- **A file older than the newest applied one is refused** (no out-of-order apply). The runner never targets Supabase: **on Supabase the CLI's own refusal of an out-of-order file keeps 2a after CR2 and CR3b, so `--include-all` is never used for 2a; the runner gives the same guarantee on the new stack** (point 11).
- **The refresh runs at the end of every run, even when nothing was applied**, and the run fails if the refresh fails.
- **The baseline records every superseded migration as applied**, so history on Neon reads as on Supabase.
- **Live is refused unless the checkout is on `main`.**
- **Neon-only files sit in their own folder, which the Supabase CLI never reads; the runner merges both folders into one sequence by timestamp** (point 7's Neon-only step lives there).
- **The history table lives in a schema of its own, not exposed by the Data API and outside the comparison job's three schemas.**
- **The baseline ships a list of the versions and checksums it supersedes; on an empty database the runner loads the baseline, writes that list as applied, then applies newer files.**

**Built in PR 2c** (`packages/db/migrate`, how-to `docs/platform/migration-runner.md`); Fable's review of PR 158: MERGE at `7721a80`, 7 Dec 2026.

**From Fable's review of PR 158, built in 2d, before any run on Neon:**

- **A. Live runs only from `origin/main`.** Live first runs `git fetch origin main`, then refuses unless `HEAD` equals `origin/main` (2c checks only that the checkout is on `main` with every migration committed).
- **B. The database knows its target.** One row in `migration_history.target`, written in the baseline's transaction. A run whose `--target` differs from it is refused.
- **C. The baseline is loaded once, judged by the database.** "Already loaded" is decided from `migration_history.baseline` (not from `applied` being empty), and a baseline with an empty `superseded` list is refused. **A baseline edited after it was loaded** (its checksum differs from the one recorded): the run is refused, naming both checksums. A loaded baseline is never edited; a schema change is a new migration. A new baseline is loaded only into an empty database (locally, a fresh one; on Neon, a new branch).
- **D. One transaction per file, checked.** `pg_current_xact_id()` is read before the file and again after its history insert; if they differ (the file committed or rolled back under the runner), the run fails loudly and names the file.
- **E. Commit errors told apart.** A commit error that carries a Postgres code (for example a deferred constraint) says "failed at commit, nothing kept". The "the commit's answer was lost; history shows whether it committed" text is only for errors without a code (the connection gone).
- **F. `keepAlive: true`** in `connect()`, so a long file on an idle-looking connection is not dropped by the network.
- **G. The baseline's files are plain SQL that `pg`'s `query()` can run.** It cannot run `COPY … FROM stdin` or psql lines: the reference rows are dumped with `--inserts` or `--column-inserts`, and `\restrict` and `\unrestrict` are stripped from the schema dump.

**Trials left.** On a Neon branch: a migration adding a function, the refresh, and the function answering through the Data API with no hand step (already stage 2's "done when"); a deliberately failed refresh is reported; a file run twice writes once; an applied file changed by one byte is refused; two runners at once, one waits; a file with `commit` refused; an out-of-order file refused.

### 2. Staging once the move is done (§8 row 2)

**Unchanged.** Free is still 100 CU-hours a project a month, 1 GB a project (20 GB an account), scale-to-zero after 5 minutes and "cannot disable"; Launch $0.106 a CU-hour, $0.35 a GB-month, **no minimum monthly fee** (proven by documentation, https://neon.com/docs/introduction/plans and https://neon.com/pricing , read 7 Dec 2026; the 0.5 GB figure of §5 is no longer shown). Spike: about 2.1 s cold start, one cycle in 26 at 6 to 8 s; a minute job keeps Free awake (182 CU-hours).

**Recommendation: (a) Neon Free, $0. Confidence high.** Trigger for (b) (paid, scale-to-zero on, roughly $1 to $10 a month *(inference)*): the month's CU-hours pass 70, or a cold start fails a CI run twice in a week. Trial left: staging's first month under 100 CU-hours with real Playwright runs.

### 3. Neon plan for live later (§8 row 3)

**Unchanged.** Launch about $19 a month at 0.25 CU always on; Scale $0.222 a CU-hour with an uptime SLA (prices proven by documentation, plans and pricing pages above, 7 Dec 2026; the 99.95% figure was not re-read: https://neon.com/docs/legal/sla not opened). **Recommendation: (a) Launch, with a larger compute as the growth path. Confidence high.** Nothing to prove before go-live.

### 4. Our own users table (§8 row 4; spike point 3)

**Question.** What do the 13 `auth.users`/`auth.identities` references point at in the baseline, how does that table sit beside `profiles` and Better Auth's tables, and when is it built?

**What we know.** The 13 (§8a.1): 8 foreign keys, 3 triggers (make a profile, copy an email change, record `line_user_id`), 2 function reads. Phase 3's "who" columns and 3M's `marketplace_account_id` are plain ids waiting for this table. LINE gives no email today (`openid profile`, `email_optional: true`); the spike's LINE token had none. `profiles.email` is nullable but `profiles_notify_channels_has_email` requires `'email'` among `notify_channels` *(a product question beyond the move)*. In the spike Better Auth had its own schema under a restricted role, uuid ids, and a security-definer link function wrote the stand-in users row.

**Documentation checks (read 7 Dec 2026).**

| Item | Result | Source |
| --- | --- | --- |
| Better Auth's tables can live in their own Postgres schema | **Proven by documentation**: `database.schemaName`, or `search_path` on the pool | https://www.better-auth.com/docs/adapters/postgresql |
| Its user ids can be uuids (so its id = ours = the token's `sub`) | **Proven by documentation**: `advanced.database.generateId: "uuid"` | https://www.better-auth.com/docs/concepts/database |
| Better Auth can hold a user with no email | **Contradicted**: "Better Auth currently requires an email address on every user record"; a provider without one fails with `email_not_found`; support is an open issue (#9124) | https://www.better-auth.com/docs/concepts/oauth |
| A placeholder address for such a user | **Proven by documentation**: `mapProfileToUser`, with an unroutable example address; the page warns such users get no reset or verification mail | as above |
| A hook can write our row in the same transaction as Better Auth's insert | **Contradicted for after-hooks**: when the insert is in a transaction, the after-hook "runs after it commits". Before-hooks: not stated | https://www.better-auth.com/docs/concepts/database |
| The existing triggers on `auth.users` can feed a table of ours on Supabase | **Needs a trial** (it is plain Postgres; Supabase's docs were not read for it) | |

**Options.** (a) **Better Auth's `user` table is the users table**: its required email forces placeholders into the table our keys and RLS hang on, and its upgrades touch our core. (b) **A table of ours** (id uuid, email nullable, created_at, disabled_at), which our keys point at; Better Auth's tables in their own schema, its user id equal to ours; one security-definer function writes our row and the profile. (c) **`profiles`**: a marketplace table with user-editable columns under the platform's membership and audit. For any of them: **build it on Supabase first**.

**Decided (Mark, 7 Dec 2026): (b), as `platform.users`, owned by the platform, with no grant to any API role (D2).** It is read only inside `security definer` functions and through foreign keys. INTEGRATION.md §1 gains its row in PR 2b. Built on Supabase first (PR 2b), so the Phase 3 and 3M plain ids gain their keys before the move.

**The link (D3, and the review's F5).**
- **It runs in Better Auth's session-create before-hook and refuses the session if it fails** (Mark, 7 Dec 2026). A user can exist in Better Auth's tables without our row, but can never hold a session without one. The **lazy repair** (on a data call from a session with no row) stays as a backstop.
- **The link is an upsert**: it creates our row and the profile if missing, and **carries an email change** (Better Auth's email to ours) on every session create.
- **A placeholder address is recognised by its reserved domain** (an address under `.invalid`, the one Better Auth's `mapProfileToUser` gives a LINE user with no email) **and stored as null** in ours. Better Auth's table keeps the placeholder, because it requires one.

**Delete (D4, and the review's F6).**
- **A user with history is disabled, never deleted** (Mark, 7 Dec 2026). If a person asks for their data to be deleted, their personal details are wiped (email, names, phone, `line_user_id`) and the row stays, `disabled_at` set. **Better Auth's `deleteUser` stays off.**
- **Today's delete rules** (on `auth.users`): `profiles.id`, `memberships.user_id` and `platform_admins.user_id` cascade; `audit_events.actor` and the four `created_by`/`recorded_by` columns (`unit_blocks`, `unit_renewals`, `stock_movements`, `reservations`) are set null.
- **What 2b does with them** *(proposal for the review of 2b)*: the 8 keys move to `platform.users`. `profiles`, `memberships` and `platform_admins` keep `cascade` (a user without history may still be removed, with its profile and access). **`audit_events.actor` and the four columns become `on delete no action`**, so the database itself refuses to delete a user who has history, which is D4 enforced. **The new keys on Phase 3's plain-id columns** (`created_by`, `picked_up_by`, `returned_by`, `override_by`) and 3M's `marketplace_account_id` are **`on delete no action`** too.
- **A booking event keeps its actor (PR 2e, `20261219000200`, Mark's OK of 8 Dec 2026).** `public.booking_events.actor_id` was `on delete set null`, but the table is append-only (a trigger raises on any update), so that action could only raise, and which key Postgres ran first decided the answer: on Supabase a customer with a booking got the bookings key's 23503 and the wipe; on the new stack (a pg_dump baseline, so another key order) the set-null ran first and the delete was refused; a shop staff member who acted on an event and had no booking was refused on both. The key is now **`on delete no action`**: the event is checked, never changed, its actor counts as history and the user is wiped and disabled. `users-table.test.ts` pins every key that acts on a user's delete (cascade, set null, set default), reached by cascades from `platform.users`, each with why it is safe, so a new one fails until someone has looked.
- **2b adds a lock-order line to root CLAUDE.md:** a `platform.users` row is only ever taken `for key share` (by a foreign key) by the booking and order functions; the link and the disable take that one row and hold no unit, product, listing, coupon or order lock.

**How 2b builds it on Supabase (the review's F7).** One migration: `lock table auth.users in share row exclusive mode` **before** the fill, so no sign-up lands between the fill and the triggers; create `platform.users`; fill it from `auth.users`; move the 8 keys and the 2 reads; then **four feeder triggers**: a new user (one trigger function that writes our row and then the profile), an email change, a new identity (`line_user_id` on the profile), and **a delete in `auth.users`** (per D4: our row is deleted only if nothing refers to it; otherwise its personal details are wiped and it is disabled). The baseline drops the four feeders; nothing else about the table differs between the stacks.

**Later notes from Fable's re-check (7 Dec 2026), for PR 2b and stage 4.**
- **L1 (2b).** The feeder falls back to wipe-and-disable only on a foreign-key refusal (`23503`). The disable path deletes the user's `memberships` and `platform_admins` rows itself, so the last-owner rule still refuses the delete in `auth.users`.
- **L2 (2b, stage 4). What stops a disabled user.** A new session: the link refuses a row with `disabled_at` set. Existing sessions: disabling deletes the user's Better Auth sessions, and a token already issued lives at most 15 minutes. Memberships and RLS: disabling removes the memberships, so the RLS helpers find nothing at once. On Supabase before the cutover, the only way to disable is the delete in `auth.users`. **Corrected 8 Dec 2026 (Fable's F1 on PR 159):** this covered the memberships only. On Supabase a token issued before the delete stays good for up to an hour (staging and live sign with asymmetric keys and `getSessionUser()` reads the claims), and with it a wiped user could write a name and WhatsApp back into their profile, make a shop (`create_shop()`) and accept an invite; an insert waiting for the wipe's lock on the profile landed too. **The guard `platform_private.refuse_disabled_user()` (`20261218000100`)** closes that, on both stacks: a disabled user is named by no new `shop_members`, `bookings`, `memberships` or `reviews` row (a review's user is its booking's customer), and their profile can't be changed (`42501`, `user_disabled`); five triggers.
- **L3 (stage 4).** A wipe also deletes that id's Better Auth user, account, session and verification rows, through our own function; the person may sign up again and is a new user. A disable without a wipe keeps them, and the link refuses.
- **L4 (2b).** Shops' customer records (`platform.customers`) are the shop's and are not wiped by this; pending invites to the address are deleted (today no invite stores an address: `public.shop_invites` holds a token only, so this binds the team invites of a later phase). **A check for 2b: what the marketplace's bookings keep about a person** (`20261024000600`): `bookings.customer_id` (a key to `profiles`, `on delete restrict`), `delivery_address` and `delivery_location`, `stripe_customer_id` and `stripe_payment_method_id`; `booking_events` and `reviews` by the same customer (`booking_events.actor_id` is `on delete no action` since PR 2e, `20261219000200`: an event's actor is history). 2b says which of these a wipe clears and which stay as the booking's record.

**Confidence medium (unchanged).** The riskiest assumption: that the before-hook refusal and the backstop between them leave no signed-in user without our row.

**Trials left.** On the local stack: a LINE user with no email signs in, gets a placeholder in Better Auth's table and a null in ours; the link made to fail, and the session refused; a row removed by hand, then repaired by the backstop; an email change carried on the next session; a membership and an audit row referring to the user; deleting a user with history is refused by the keys, and the disable path wipes and keeps the row. On Supabase: the four feeders keep `platform.users` equal to `auth.users`, a sign-up during the fill is not lost, and an `auth.users` delete of a user with history disables instead.

### 5. Where the `role: anon` token is signed, and how long it lives (§8 row 5; spike point 5)

**Question.** Every signed-out call needs a signed `role: anon` token (spike: no token is 401). Who signs it, with which key, for how long?

**Documentation checks (read 7 Dec 2026).**

| Item | Result | Source |
| --- | --- | --- |
| A request with no token is refused | **Contradicted by Neon's page, against the spike.** Neon says requests whose token carries no `role` claim, "including unauthenticated or guest access", run as `anonymous`; the spike measured HTTP 401 with no token. Trust the spike; the smoke suite checks it again | https://neon.com/docs/data-api/access-control |
| The Data API takes a JWKS address | **Proven by documentation** | https://neon.com/docs/data-api/custom-authentication-providers |
| One JWKS with several keys, or several JWKS entries at once | **Needs a trial.** Not stated; Neon's API has `POST /projects/{project_id}/jwks` with list and delete, scoped by branch and role names, which suggests several entries *(inference)* | https://neon.com/docs/reference/api/projects/add-project-jwks.md |
| Algorithms Neon accepts | **Not stated** in general (RS256 or ES256 named in a provider note). The spike's ES256 worked | custom-authentication-providers page |
| PostgREST (the local stack) takes a JWKS with several keys and matches `kid` | **Proven by documentation** | https://docs.postgrest.org/en/stable/references/auth.html |

**Options.** (a) signed per request, short-lived, with the private key in every function; (b) **one long-lived anon token** signed once by a script, kept in each site's environment, rotated with the key; (c) signed by Better Auth for a pseudo-user (not recommended).

**Recommendation: (b). Confidence medium (unchanged).** If point 10 adopts one key that we own, every token kind is checked against one JWKS with one key, and the multi-key question only matters during a rotation. The anon token grants only what `anon` grants, which is public by design. Its risk is silent expiry: a calendar line in the runbook and an expiry check in the smoke suite.

**Trials left.** No token (401) and no-`role` token (`anonymous`, must never be issued) on a Neon branch; the anon token reads exactly what `anon` reads today; a forged or expired token refused; during a rotation, two keys in the JWKS, both `kid`s accepted.

### 6. `public.shop_numbers_readable()` and the rest of `public` [added in §8a]

**What changed.** The count is now known (§8a.1): in `public`, **10 functions** read `auth.uid()` (`accept_shop_invite`, `create_shop`, `create_shop_invite`, `flag_bike_model_edit`, `flag_model_child_edit`, `flag_shop_edit`, `is_admin`, `is_shop_member`, `is_shop_owner`, `shop_readiness`), **1** reads `auth.role()` (`shop_numbers_readable`), and **7 policies** read `auth.uid()`. The static test still does not read `public`.

**Options.** (a) re-point `shop_numbers_readable()` alone now; (b) leave it to the baseline and extend the static test to `public`; (c) leave both; **(d) fold it into point 11 (d)**, which re-points all of these on Supabase and extends the test to `public` at 0. **Recommendation: (d) if point 11 (d) is chosen, else (b). Confidence high.** Ownership note: `public` functions would call `platform_private.app_uid()`; a marketplace function depending on a platform schema needs INTEGRATION.md's word, or a `public` twin of the two functions *(proposal for the review)*. Nothing to prove beyond the test.

### 7. The service path on Neon, and the price-writing functions [added in §8a]

**Question.** How does server code that acts as the service role (online booking through `bookOnline()`, the marketplace's admin pages, `lib/auth/sync-role.ts`, `lib/stations/refresh.ts`, the seed, `packages/db/src/admin.ts`, and from 3M `marketplace_api`) reach Neon? **And, new: how are the price-writing functions made callable only through a server-only login** (Mark, 1 Dec 2026), when staff calls today run as `authenticated` with the user's own token (`apps/platform/lib/staff-booking.ts`, `lib/order-calls.ts`, the order page's actions) and those functions judge the staff member through `app_uid()`?

**What we know.** A SQL-made `service_role` with BYPASSRLS works, and a `role: service_role` token through the Data API sees what RLS hides (spike row 3); a direct pooled connection with `set local role service_role` works and clears at commit, but cannot be done for Neon's `authenticated` (spike row 8, point 7). A `service_role` token carries no user, so `app_uid()` is null, and many functions **trust `service_role` as the online channel** (the list below): it cannot stand in for a staff member's call.

**Documentation checks (read 7 Dec 2026).**

| Item | Result | Source |
| --- | --- | --- |
| The Data API switches to whatever role the token's `role` claim names, if granted to `authenticator` | **Proven by documentation**: it "runs `SET ROLE` to the role the claim names" | https://neon.com/docs/data-api/access-control |
| PostgREST (local stack) does the same | **Proven by documentation** (`GRANT <role> TO authenticator`) | https://docs.postgrest.org/en/stable/references/auth.html |
| Both expose the token's claims as `request.jwt.claims` | PostgREST: **proven by documentation** (https://docs.postgrest.org/en/stable/references/transactions.html). Neon: **not stated**; the spike proved it | |
| A SQL-made role on Neon can have BYPASSRLS | **Not stated** by Neon (its roles page says roles made in SQL do not get `neon_superuser`); the spike proved it | https://neon.com/docs/manage/roles |
| A role of our own other than `anon` and `service_role`, named by a token, through Neon's Data API | **Needs a trial** (documented in general; only `anon` and `service_role` were run) | |

**Options.**

| | Option | Cost and risk |
| --- | --- | --- |
| (a) | **A short-lived `service_role` token signed on the server**, through the same Data API client | One data path: same codes, row helpers, 8 s timeout, `try_again`. The key is as dangerous as today's service-role key. Cannot carry a staff call (no user; trusted as the online channel) |
| (b) | **A direct pooled connection** with `set local role` and claims set per transaction | A second data path; claims set by hand on every transaction; a database password in each function that uses it |
| (c) | (a) for app code, (b) for scripts only | Scripts already connect directly |
| **(e), new** | **A server-only role of our own, `platform_server`** (`nologin`, no BYPASSRLS, granted to `authenticator`). **It is never treated as `service_role`, anywhere.** Its access comes **from the EXECUTE grant alone**: it is the only role besides `service_role` with EXECUTE on the price-writing functions, which are revoked from `authenticated`. The platform server signs a short-lived token `{role: platform_server, sub: <staff user id>}` only after it has checked the session and priced the call. **Inside the functions the caller is judged as a member through `app_uid()`, exactly as `authenticated` is today**: `has_role()`, `staff_may()`, `booking_roles()`, the channel rules and the audit see the same staff member and answer the same way. Better Auth's tokens can never carry that role, because their `role` is a constant | One more token kind and one more role; **no function body changes for it** (every role test is against `'service_role'`, so `platform_server` already takes the member branch). Reads stay on the user's own token and RLS. The signing key in the platform's server environment (point 10). $0 |

**The rule for (e), and why no body changes.** Every role test in the final schema is `app_role()` (or `auth.role()`) compared with `'service_role'`; none names `authenticated` or `anon`. A `platform_server` caller therefore goes down the member branch everywhere, as `authenticated` does. **What must never happen: adding `'platform_server'` beside `'service_role'` in any of these tests**, because that would let a staff call skip `has_role()`, the member rules, the channel rule or the price-change permission. A static check (stage 2's) refuses any body that names `platform_server`.

**Every function whose final body branches on the caller's role** (recount of 7 Dec 2026, 87 migrations: final bodies searched for `app_role()` and `auth.role()`; 21 functions, plus 35 public functions that reach the four caller helpers marked †):

| Function | For `service_role` | For `platform_server` (must be, and is, the member path) |
| --- | --- | --- |
| `platform_private.order_caller()` † | Passes without `has_role()` unless the rule is `members`; may act on online orders (`channel` rule) and cancel a Moto Mangos order | `has_role(booking_roles(action))` required; online orders and Moto Mangos cancels refused, as for staff |
| `platform_private.status_caller()` † | `work` and `settings` allowed without membership; `revert` refused | Membership and, for `revert`, `staff_may('revert')` |
| `platform_private.ledger_caller()` † | Source recorded as `server` | Source `staff` when a member, else none (refused) |
| `platform_private.read_role()` † | Reads as `service_role` | The member's role from `memberships`, or null |
| `platform_private.reserve_core()` | Online channel allowed; staff check skipped | Staff check (`booking_roles`); online channels refused |
| `platform_private.reserve_existing()` | `not_allowed` skipped | `has_role(booking_roles('reserve'))` |
| `platform.add_to_order()` | Skips the reserve-role check on a draft | `has_role(booking_roles('reserve'))` |
| `platform.cancel_order()` | Default `cancelled_by` = `customer` | Default `shop` |
| `platform.return_rental()` | Records a return as it happens (`status_caller('work')`); never back-dated, never a waiver | A back-dated return needs `staff_may('edit_return_time')` and a reason; a waiver needs `waive_late_charge` or `change_price` |
| `platform.edit_return_time()` | Refused | `has_role(orders)` and `staff_may('edit_return_time')` |
| `platform.swap_rental_unit()` | A manual price without `change_price` | `staff_may('change_price')` required for a manual price |
| `platform.restore_order()` | May restore an online order | Online orders refused |
| `platform.order_money()`, `pickup_blockers()` | Skip the read-role check | `pricing_roles('read')` / `booking_roles('orders')` |
| `platform.move_unit()` | Skips owner-or-manager | Owner or manager |
| `platform.availability()`, `booking_inputs()` (`auth.role()`) | Skip `booking_roles('read')` | `booking_roles('read')` |
| `platform.record_chargeback()`, `record_reversal()` | The only callers | Refused (`not_allowed`); not granted anyway |
| `platform_private.audit()` (`auth.role()`) | Any tenant | Must be a member or a platform admin |
| `public.shop_numbers_readable()` (`auth.role()`) | Always readable (also a null role: a job) | Live shop or member (not granted; reached inside definers only) |

† Reached by: `archive_order`, `assign_order_units`, `bookings_at_risk`, `cancel_order`, `cancel_rental`, `change_rental_dates`, `confirm_order`, `customer_completed_rentals`, `extend_rental`, `order_deposits`, `order_history`, `order_list`, `order_view`, `pick_up`, `product_orders`, `record_deposit`, `record_payment`, `record_refund`, `restore_order`, `return_early`, `return_rental`, `revert_pickup`, `revert_return`, `save_order`, `swap_order_coupon`, `swap_rental_unit`, `timeline`, `today_board`, `unarchive_order`, `unreserve_order`, `write_off_credit` (all `platform.`). Two role checks by name and not by claim: `products_keep_catalog_outcome()` (`current_user in ('authenticated','anon')`, a trigger on direct product writes, which `platform_server` cannot make: it has no table grants) and `platform_admins_audit()` (records `current_setting('role')`, a table `platform_server` never writes).

**The 14 price-writing functions** (every public function that accepts a charge, a price or an amount from the caller and writes `order_charges` or a coupon amount; final bodies and grants read 7 Dec 2026: 13 on `main` then, and `change_late_charge` added by charge rules CR3b, migration `20261215000100`). All are `security definer` and granted today to `authenticated` (and `service_role` unless noted):

| Function | What it takes from the caller | In Mark's 1 Dec wording? |
| --- | --- | --- |
| `create_order` | `charges`, `coupon.amount` | Yes |
| `hold_order`, `reserve_order` | `coupon.amount` only (no charges today: they take the draft's charges) | Yes ("with charges"); today the amount they take is the coupon's |
| `save_order` | `charges` (re-priced, `replace`) | Yes |
| `add_to_order` | `charges` | Yes |
| `change_rental_dates` | `charges` | Yes |
| `cancel_rental` | `charges` | Yes |
| `return_rental` | `late_charge` | Yes ("the return's late charge") |
| `extend_rental` | `charges` | **Proposal** |
| `swap_rental_unit` | `charge`/`charges`, a `manual` price, a refund | **Proposal** |
| `return_early` | `charge`/`charges`, a refund | **Proposal** |
| `edit_return_time` | a late charge `amount` (granted to `authenticated` only) | **Proposal** |
| `change_late_charge` (CR3b, `20261215000100`) | a `late_charge` or a waiver, and a `difference` (granted to `authenticated` only; shares `edit_return_time`'s core, `platform_private.edit_return()`) | **Added by CR3b**, after the decision: the same kind as `edit_return_time` |
| `swap_order_coupon` | `coupon.amount`, `charges` | **Proposal** |

**Not on the list, for the review:** `record_payment`, `record_refund`, `record_deposit`, `write_off_credit` take money that staff counted (cash in hand), not a price the database could compute: proposed to stay on the user's token, with `ledger_caller()`'s `staff` source. `save_product_pricing`, `save_pricing_settings`, `save_price_rule`, `save_price_template` and `save_coupon` write price inputs (owners' and managers' settings), not charges: unchanged. `revert_return`, `restore_order` and `unreserve_order` take no amount.

**Called from inside other functions.** No price-writing function is called by another public function (searched: no final body calls one of the 14). Each is `security definer` and calls only `platform_private` cores, which run as the owner, so revoking EXECUTE from `authenticated` changes no internal call, and pg_cron (the owner) calls none. `app_uid()` and `app_role()` read the transaction's `request.jwt.claims`, which a `security definer` call does not change, so the staff member is seen the same way at every depth. **What `platform_server` needs, and nothing more:** USAGE on schema `platform` (the Data API resolves the function there); EXECUTE on the 13 functions; **no** USAGE on `platform_private` and no EXECUTE on `app_uid()`/`app_role()` (they are reached only inside definers); **no** table grants and no RLS policy (every policy is written `to authenticated` and stays so: `platform_server` never reads or writes a table directly; no function on its path is `security invoker`). `default-grants.test.ts` lists the new role's grants. The server keeps reading with the user's own token.

**Decided (Mark, 7 Dec 2026, D5): the revoke from `authenticated` is Neon-only, and covers all 13** (8 in the 1 Dec wording, 5 proposed). The payment functions stay on the user's own token.

**How it is applied (the review's F2 and F9).**
- **A Neon-only step after the baseline**: `revoke execute … from authenticated` on the 14 and `grant execute … to platform_server`, in its own file that the runner applies on the new stack only. The comparison job (point 11) names these grants in its allow-list. **A test on the new stack shows `authenticated` refused (`42501`) on each of the 13.**
- **The second Neon-only step: PUBLIC's USAGE on schema `public` (step 4.2, `supabase/neon-only/20261221000200_platform_better_auth_grants.sql`; P1, Mark, 11 Dec 2026).** Until then every role reached `public` through PUBLIC, and with it the 35 functions there that PUBLIC may execute (the marketplace's from before the switch, which `anon` calls); Postgres cannot refuse one role what PUBLIC holds. The step revokes it from PUBLIC and restates `anon`'s, `authenticated`'s and `service_role`'s by name (they held it by name already). Who loses it, and whether they need it: **`authenticator`** (the Data API's login role) does not: PostgREST reads its schema cache from the catalog and runs each request as the token's role, whose own USAGE applies (proved locally: `postgrest.stack.test.mts`, `types.stack.test.mts`; **Neon's own authenticator is a Neon proof item**, row 4.2); **`platform_server`** does not: its 14 functions are in `platform` and run as their owner with an empty search path (`price-writers.test.ts`, 6/6 on the new stack); **`better_auth_login`** does not: its search path is `better_auth` and its three functions are in `platform_private`; **Neon's `anonymous`** must not; **the owner role** (and so the migration runner and any pg_cron job, which run as it) keeps it, owning `public` through `pg_database_owner`; superusers, `pg_read_all_data` and `pg_write_all_data` keep it by their nature. So no role gets a grant it did not hold by name before. **Tests (seen red first):** a role with no grant of its own, standing in for Neon's `anonymous`, is refused `public.slugify()`, which it could call before (`better-auth.test.ts`); the roles that may use `public` are exactly the three API roles apart from the owner, superusers and the read-all/write-all roles (`neon-only.stack.test.mts`); PUBLIC holds nothing on `public`, the three keep USAGE by name. The grants snapshot changes only by PUBLIC's line and the new objects (`neon.proof.test.mts` names both). **On Supabase nothing changes**: the step is Neon-only.
- **When it switches on, so staff calls on the new stack never break in between.** The step is in place from PR 2f (the baseline itself comes in PR 2d, point 11). Before then, PR 2e gives the database tests a helper that sends the 14 through a `platform_server` token on the new stack and through the user's own token on Supabase, so the new-stack suite never calls them as `authenticated`. No app reaches a Neon database before stage 8, and stage 5 (which moves every staff call to the server-signed token behind its switch) is merged before stage 8. So the revoke never meets an app caller that still uses the user's token.
- **The `platform_server` token lives 60 seconds or less and never leaves the server** (never in a cookie, a response or the browser).
- **`platform_private` is never an exposed schema**: PR 2f reads the Data API's `db_schemas` back and fails unless it is exactly `public, platform`.

**Recommendation for the rest: (a) for service code and (c)'s direct connection for scripts only (seed, copy, cutover checks). Confidence medium.** (e) meets Mark's 1 Dec rule without losing who called, and needs no function body to change, provided the rule above holds. Built at the move, as Mark decided (on Supabase the platform holds no signing key today); 3M's `marketplace_api` uses (a). **The role belongs in stage 2's bootstrap**, so its design is agreed before stage 2, although its callers (17 database test files, 4 Playwright files, `packages/booking`, `lib/staff-booking.ts`, `lib/order-calls.ts` and the order page's actions) change in stage 5.

**Trials left.** On the local stack and a Neon branch:
- a token naming `platform_server` runs as that role and `app_uid()` is the staff member; `authenticated` is refused each of the 14 (`42501`) on the new stack, and still accepted on Supabase;
- **for each of the 14, a `platform_server` token for a mechanic, for a member of another shop, for a user with no membership, and with no `sub`, is refused exactly as that person's own token is today** (the same reason code, nothing written), and an owner's and a manager's are accepted as today;
- the price-change, waive and edit-time permissions refuse through `platform_server` as through `authenticated`;
- `platform_server` cannot read or write any table directly, nor call `platform_private`;
- `reserve_order()` with a coupon through the real factory answers `55P03`, `57014` and `40P01` as today;
- ESLint keeps the signing helper inside `packages/db`; the static check refuses a body naming `platform_server`.

### 8. Generated types after Supabase CLI v4 [added in §8a]

**Documentation checks (read 7 Dec 2026).** `--db-url` on `gen types` is deprecated in v3 and removed in v4; `--remote` accepts "a database URL" (**proven by documentation**, https://supabase.com/docs/reference/cli/supabase-gen-types). Whether it works against plain Postgres that is not Supabase: **not stated, needs a trial** (the spike ran 2.121.0 `--db-url` against Neon: same file apart from `graphql_public`). v4 is pre-release only (https://github.com/supabase/cli/releases).

**Recommendation: keep the CLI for types only: pin 2.x (today `^2.121.0`, which the spike proved) through the move; when the CLI is raised to v3, switch to `--remote=<url>`. Confidence medium (unchanged).** Reopen if the pinned CLI stops working, or after stage 10, when a Supabase tool kept only for types should be weighed against a small generator. Trial left: the same file, text for text, from the local stack of point 9 and from a Neon branch.

### 9. The local stack's database image [added in §8a]

**Documentation checks (read 7 Dec 2026).** Neon on Postgres 17: PostGIS 3.5.7, pg_cron 1.6 (1.6.7 in an example), btree_gist 1.7, pgcrypto 1.3, citext 1.6 (**proven by documentation**, https://neon.com/docs/extensions/pg-extensions). PostgREST has an official image (`postgrest/postgrest`; latest release v16.7, 5 Dec 2026) (https://docs.postgrest.org/en/stable/explanations/install.html , https://github.com/PostgREST/postgrest/releases/latest). Two PostgREST behaviours that **differ from Neon** and that the local stack must neutralise (**proven by documentation**): it applies the switched-to role's settings such as `statement_timeout` (https://docs.postgrest.org/en/stable/references/transactions.html), where Neon applies only the login role's 8 s (spike row 4); and with `db-anon-role` unset, anonymous access is blocked (https://docs.postgrest.org/en/stable/references/configuration.html), which is how to mimic Neon's 401 for no token.

**Recommendation: (a) our own small Dockerfile** (the official PostGIS image plus pg_cron and citext at Neon's versions), with the official PostgREST image; the bootstrap sets `statement_timeout = 8s` on `authenticator` only and no setting on `anon`, `authenticated` or `service_role`, and PostgREST runs with no anon role. **Decided (Mark, 7 Dec 2026, D6): our own image, built in CI.** **The bootstrap creates schema `extensions` and installs PostGIS and pgcrypto there, on Neon and locally** (the review's F11), as on Supabase today. **Confidence medium (unchanged).** Trial left: build time in CI within today's job; every database test file passes on it.

### 10. One Better Auth for two apps, or two [added in §8a]

**Documentation checks (read 7 Dec 2026).**

| Item | Result | Source |
| --- | --- | --- |
| The JWT plugin can sign with our own function and publish our own JWKS | **Proven by documentation**: `jwt.sign` with `jwks.remoteUrl` (required when `sign` is used); custom key storage through `jwt.adapter` | https://www.better-auth.com/docs/plugins/jwt |
| Supplying a key pair directly (no `sign` function) | **Not stated** | as above |
| The payload can be shaped, so `role` is a constant | **Proven by documentation**: `definePayload` (its example copies `user.role`; ours would return the constant) | as above |
| Algorithms | EdDSA (default), ES256, RSA, PS256, ES512: ES256 is offered (**proven by documentation**); which Neon accepts is not stated (point 5) | as above |
| Key rotation | **Proven by documentation**: `jwks.rotationInterval`, `gracePeriod` (30 days) | as above |
| Two Better Auth instances on one set of tables | **Needs a trial** (not stated) | |
| Cross-domain cookies for two brands | Only cross-**sub**domain cookies are documented; not needed for (b) | https://www.better-auth.com/docs/reference/options |

**Options.** (a) two instances, two key sets; (b) **one user table and one key we own; a Better Auth instance in each app**, each with its own cookies, providers' callbacks and branded emails, both signing through our signer; (c) one sign-in service on one domain.

**Recommendation: (b). Confidence medium (unchanged), with the open question of 25 Nov answered:** Better Auth does not need to hold our key: it calls our signer (`jwt.sign`) and points at our JWKS (`remoteUrl`). So **one signing helper of ours signs all four token kinds** (user, anon, `service_role`, `platform_server`), one key, one JWKS, which points 5 and 7 then rely on. Better Auth's tables are created by our migrations from its generated SQL (point 1), so neither app runs Better Auth's own migrate. **Trial left:** both apps' instances writing to one set of tables at once (sign-up in each, the same Google account in both).

### 11. Two schema histories while both stacks run [added in §8a]

**Question.** From stage 2 to the cutover, Supabase runs 87 migrations plus new ones, and Neon a baseline built from the final schema. How does a migration written in that window reach both, given that **18 migrations re-create functions behind md5 checks** (PRs 141 and 144 the latest) and more are coming?

**What we know (new since 25 Nov).**
- A guard compares `md5(pg_proc.prosrc)` with the hash the author saw (for example `20261214000100` checks 10 bodies). A guarded migration loads on Neon only if each checked body there is **byte for byte** Supabase's.
- `pg_dump --schema-only` writes a function body as stored (`prosrc`), so a baseline dumped from Supabase keeps every body it does not rewrite *(inference: true for `plpgsql` and `sql` bodies written as strings; no migration uses `begin atomic`, checked with `grep`)*.
- **No md5-checked function names `auth.*` in its final body** (§8a.1). So under (a), every guard written so far would pass on the baseline. The risk is narrow and real: a future migration that re-creates one of the **27 rewritten functions** (the RLS helpers `my_tenant_ids`, `has_role`, `is_member`, `my_role`; `audit`; `availability`; `booking_inputs`; …) with a guard would carry Supabase's hash, which differs on Neon. Phase 3 follow-ups and 3M touch exactly those helpers *(inference)*.
- Neon's schema diff compares **Neon branches only** (https://neon.com/docs/guides/schema-diff , read 7 Dec 2026), so it cannot compare Supabase with Neon: the comparison is ours to build.

**Options.**

| | Option | Cost and risk |
| --- | --- | --- |
| (a) | **Write once, run on both, compare in CI** (today's working rule) | Fails on the first guarded re-creation of a rewritten function, unless that migration carries two hashes or re-points it itself. The rule is easy to forget |
| (b) | **Freeze schema changes** from stage 2 to the cutover | Simple; holds up Phase 3 follow-ups, the charge rules' remaining stages and 3M's stage 0 (allowed before the cutover, 3M Q3) |
| (c) | **Two copies of each migration** | Drift |
| **(d), new** | **Converge Supabase first.** Before the baseline is cut, one migration on Supabase re-points the 27 function bodies, 9 policies and 4 defaults to `app_uid()`/`app_role()` (themselves behind md5 guards, as is the house pattern), and point 4's migration moves the 8 keys and 2 reads to our users table. Then every function body, guarded or not, hashes the same on both stacks, and the two schemas differ only by a written allow-list (below). Then (a) for everything after | One migration of moderate size touching the RLS helpers: behaviour must stay identical (the stage 1 test already holds `app_uid()` = `auth.uid()` and `app_role()` = `auth.role()` for anon, owner, staff, service role and no request). `caller-functions.test.ts` widened to `public` and pinned at 0. On staging before stage 2's baseline |

**What (d) must get right** (checked 7 Dec 2026 from the final definitions; nothing run).

- **Who may call `app_uid()` and `app_role()`.** Both are revoked from `public` and `anon` and granted to `authenticated` and `service_role` (`20261123000100`); `anon` has no USAGE on `platform_private` (only `authenticated`, `20261109000100`, and `service_role`, `20261116000200`). Today's `auth.uid()` has no such limit. So a re-pointed object raises `42501` wherever **anon reaches it with its own rights**. Checked for each of the 27 functions, 9 policies and 4 defaults:

  | Objects | Runs with whose rights | Can anon reach it with its own rights? |
  | --- | --- | --- |
  | 24 functions that are `security definer` (the RLS helpers, `assert_can_change`, `audit`, `tenant_members`, the six trigger functions in `platform_private`, `accept_shop_invite`, `create_shop`, `create_shop_invite`, `flag_model_child_edit`, `flag_shop_edit`, `is_admin`, `is_shop_member`, `is_shop_owner`, `shop_readiness`, `shop_numbers_readable`) | The owner's | **No.** Inside a definer, `app_uid()` runs as the owner. `is_admin()`, `is_shop_member()` and `is_shop_owner()` are executable by anon (never revoked) and used in anon-visible and storage policies, which is safe for this reason |
  | `platform.availability()`, `platform.booking_inputs()` (invoker) | The caller's | **No**: revoked from `public, anon`, granted to `authenticated, service_role` |
  | `public.flag_bike_model_edit()` (invoker, a `before insert or update` trigger on `public.bike_models`) | The writer's | **No**: insert and update on `bike_models` are revoked from anon (`20261024000400`) and granted only to `authenticated` by column; the trigger never fires for anon |
  | 9 policies (`profiles` 3, `bookings`, `booking_events`, `reviews` 2, `shop_contacts`, `platform.platform_admins`) | The querying role's | **No**: all 9 are `to authenticated` (none to `anon` or `public`) |
  | 4 column defaults (`unit_blocks`, `unit_renewals`, `stock_movements`, `reservations`) | The inserting role's | **No**: anon has no USAGE on schema `platform` (granted only to `authenticated, service_role`, `20261110000100`) |

  **Result: none.** How checked: a script over the final definitions for each object's `security definer`/`invoker`, the grant and revoke history of its EXECUTE, and each policy's `to` list; then the table grants and schema USAGE behind each invoker path, read by hand (`grep` on `revoke … from anon`, `grant usage on schema`). No view names `auth.*`. **No fix is needed, and `default-grants.test.ts` does not change.** Two other callers checked: `service_role` has EXECUTE and USAGE on `platform_private`; GoTrue's and Storage's own roles reach only definer functions (the triggers on `auth.users` call none of the 27). The convergence migration adds a test: as anon, read every anon-visible table and call every anon-executable function once, with no `42501`.
- **Null role, empty or malformed claims.** Supabase's `auth.role()` reads the older setting `request.jwt.claim.role` first, then `request.jwt.claims ->> 'role'`; `app_role()` reads only the second (nothing sets the first: PostgREST v16 here). Both turn an empty string into null, and both raise `22P02` on claims that are not JSON or a `sub` that is not a uuid. So `shop_numbers_readable()`'s `coalesce(…, 'service_role')` and `audit()`'s same rule still treat a null role (pg_cron, a migration) as a job inside the database. `caller-functions.test.ts` already holds the two pairs equal for anon, an owner, staff, the service role, no request and empty claims; add **malformed JSON**, **`{}`**, **a non-uuid `sub`** and **a `role` that is not a string**, each answering the same through both pairs.
- **Query plans.** Supabase's `auth.uid()` is plain `language sql stable` and can be inlined; `app_uid()` and `app_role()` have `set search_path = ''`, so Postgres never inlines them. All 9 policies already wrap the call as `(select auth.uid())`, an InitPlan evaluated once per statement, so the policies' plans keep their shape. The cost lands **inside the definer helpers that policies call row by row** (`is_shop_member()`, `my_tenant_ids()`, `has_role()`, …): each call adds one non-inlined function call *(inference: microseconds per row)*. **Benchmark, before and after, on the same stack:** `apps/platform/tests/db/order-reads-speed.test.ts` (the existing speed test), plus `explain (analyze, buffers)` as a staff member of a seeded shop on a products-and-prices read, `platform.order_list()`, and the marketplace's members' read of `public.bookings`. **If it is slower by more than decision 13's line**, the fallback (the review's F8) is to drop `set search_path` from these two functions only **and schema-qualify their bodies** (`pg_catalog.current_setting(…)`, `::pg_catalog.jsonb`, `::pg_catalog.uuid`), so they can be inlined and still resolve nothing through a caller's search path; the test's "empty search path" assertion changes and the reason is written in the migration.
- **Ordering.** The convergence migration comes **after `20261214000100`** (charge rules CR2), which reaches staging only together with CR3. **Charge rules CR3b** (after CR3) has a migration of its own (changing a late charge at the same return time, with N4 and N5) and re-creates `edit_return_time()`, `store_charges()` and `order_history()` (built 7 Dec 2026), none of which is among the 26 that 2a re-creates. **Timestamps are reserved: `20261215000100` for CR3b and `20261216000100` for 2a.** Either may merge first, but **2a goes to staging only after CR3b's migration is there**. On Supabase the CLI's own refusal of an out-of-order file keeps this, so `--include-all` is never used for 2a; the runner gives the same guarantee on the new stack (point 1). Any other open migration that re-creates one of the 27 also goes first, and 2a re-hashes its bodies then.
- **Live (D1, Mark, 7 Dec 2026; the review's F1).** Live is 34 migrations behind `main` (53 of 87 applied, by the review's count). **It is brought up to `main`, 2a and 2b included, by the normal push at least two weeks before the cutover, and only on Mark's word "publish".** So on the day live's schema is the converged one, and the cutover copies data between two schemas that already match. **Before any "publish" to live, one read-only select on live** (Fable, review of PR 169): `select datlocprovider, datcollate, datctype, datlocale from pg_database where datname = current_database()` on the app's database, to confirm live is ICU `en-US` like staging (`i`, `en_US.UTF-8`, `en_US.UTF-8`, `en-US`). Everything under open point 18 assumes it; Mark runs it, or says who does. **Done 10 Dec 2026 (the coordinator, read-only):** `i`, `en_US.UTF-8`, `en_US.UTF-8`, `en-US`, `datcollversion` `153.121`, Postgres 17.11, `en-US-x-icu` `153.121`; S1 settled.

**What the baseline is, and what the comparison checks (the review's F3).**
- **The baseline is two files:** the schema (a `pg_dump --schema-only` of the converged Supabase schema, less the allow-listed objects) **and a reference-rows file**, with its tables listed. Migrations insert rows that the schema alone does not carry: the stations (`20261107000100`), the bike catalog (`20261104000200`), and any other insert outside a function body (PR 2d makes the full list by searching every migration). **The old migrations cannot replay on plain Postgres** (they name `auth.*`, `storage.*` and `for role postgres`), so the new stack has no schema until the baseline exists: **the baseline is built in PR 2d**, with the local stack.
- **The comparison job** (PR 2f) loads the baseline plus every newer migration on the local stack, replays all migrations on a Supabase-shaped local stack, and compares **`public`, `platform` and `platform_private`**, with a **written allow-list** of what may differ: the four feeder triggers, the storage policies, the six default privileges in `public` (postgres's and `supabase_admin`'s; `service_role`'s three in `platform` are kept and compared, without the owner's name; corrected 8 Dec 2026, PR 2d), pg_cron (the extension and its schedules), and point 7's Neon-only grants. It **also compares the reference tables' rows and `cron.job`** (empty on the new stack; the scheduling script of stage 7 is checked against it on live).
- **Role attributes and the grants to `authenticator` are checked separately** (the bootstrap's own test), because they are not in a schema dump.
- **Once before the cutover, live's schema is diffed against a local replay** of `main` (after D1's push), with the same allow-list.

**Decided (Mark, 7 Dec 2026): (d), then (a).** Confidence medium (was low). Why the recommendation was made: the count shows the danger is confined to 27 known function bodies, and converging them on Supabase removes it rather than managing it; it also makes the baseline nearly a plain dump, which is much easier to review. The CI comparison is still needed for the window: load the baseline plus every newer migration on the local stack, `pg_dump --schema-only` both, and diff with the allow-list above.

**Trials left.** The convergence migration's full database suite on Supabase (CI), with the anon sweep and the new claims cases; the speed benchmark before and after; the comparison job showing nothing outside its allow-list, rows and `cron.job` included; one real migration from the window (a guarded re-creation) through both; live diffed against a local replay once, after D1's push.

### 12. The session check on every request [added in §8a]

**Documentation checks (read 7 Dec 2026).** Better Auth's `session.cookieCache` lets `getSession` skip the database, with `compact`, `jwt` or `jwe` encoding; **revoked sessions stay active elsewhere until the cache expires** (**proven by documentation**, https://www.better-auth.com/docs/concepts/session-management). Its default age is not stated (examples use 5 minutes). Some actions always check the database (2FA verification, account linking, passkeys).

**Recommendation: (a) the cookie cache**, its age no longer than the 15-minute Data API token, and the Data API token **signed locally by our signer** from the cached session (point 10) rather than fetched from Better Auth's token route, so a page costs no database round trip for sign-in. **Confidence medium (unchanged).** Trial left (stage 4): page timings with the switch on and off from the same region, within decision 13's line; a revoked session stops within the cache's age.

### 8a.2 For the Fable design review (done; what remains)

**The review is done** (7 Dec 2026, at `faa335b`: agree with changes on 11, 7, 4 and 1; agree on 9) and Mark decided D1 to D7 and point 11 (d) the same day. Its findings are applied above: F1 and D1 in point 11 and §7.6; F2, F9 and D5 in point 7; F3, F8 and C2 in point 11; F4 and C1 in §8a.1 and throughout; F5, F6, F7, D2 to D4 in point 4; F10 and D6 in point 1; F11 in point 9 and stage 2's roles.

**Still open** (none blocks stage 2): point 7's service path for service code (a) and scripts (c); points 5, 10 and 12 before stages 4 and 5 (in practice one decision: one key we own) **(all four decided by Mark on 10 Dec 2026: §8b, K1 to K15; no longer open)**; point 8 (types); point 2 after stage 8; point 3 when a shop asks. **For the review of PR 2b:** the delete rules proposed in point 4 (`no action` on the audit and "who" columns).

**Stage 2 as PRs.** Every one is risky code under Mark's 30 Nov rule: **an Opus build, then an independent Fable review before merge (D7, 7 Dec 2026).**

| PR | Content | After |
| --- | --- | --- |
| 2a | **Convergence on Supabase** (points 11 d, 6): re-point 27 bodies, 9 policies, 4 defaults behind md5 guards; the static test over `public` at 0; the anon sweep and the claims cases; the speed benchmark before and after. Timestamp `20261216000100` (reserved; CR3b has `20261215000100`); either may merge first; to staging only after CR2, CR3 and CR3b's migration | Can be built now |
| 2b | **`platform.users` on Supabase** (point 4): the lock, the fill, four feeder triggers, the 8 keys and 2 reads, keys on the plain-id columns, the delete rules, INTEGRATION.md's row, the CLAUDE.md lock-order line. **Built** (`20261217000100`, merged as `1118a51`, on staging since 8 Dec 2026, not on live; docs/PROGRESS.md "Neon PR 2b"): 7 new keys (`customers.created_by`, `customers.marketplace_account_id`, `orders.created_by`, `rentals.picked_up_by`, `rentals.returned_by`, `order_lines.override_by`, `payments.recorded_by`); `auth.users` locked ACCESS EXCLUSIVE, not SHARE ROW EXCLUSIVE (the key drops take it anyway; no upgrade, no deadlock with a sign-in); L4 as proposed (an open booking refuses, finished ones lose the delivery address and place). Awaits Fable's review | 2a |
| 2c | **Migration runner** (point 1) with every guarantee and its test | Can be built now |
| 2d | **Local stack**: our image, Compose, PostgREST (no anon role; timeout on `authenticator` only); the bootstrap (schema `extensions` with PostGIS and pgcrypto; `anon`, `service_role`, `platform_server`); the grants snapshot test; **the baseline (schema and reference rows)**; types from it. **From Fable's review of PR 158, before any run on Neon: point 1's A to G** (live only at `origin/main`; the `migration_history.target` marker; "already loaded" from `migration_history.baseline`, an empty superseded list refused, an edited loaded baseline refused; the `pg_current_xact_id()` check; commit errors with a code told apart; `keepAlive`; the baseline dumped as plain SQL with `--inserts`, `\restrict` and `\unrestrict` stripped). **The baseline includes the disabled-user guard** (`platform_private.refuse_disabled_user()` and its five triggers: before insert on `public.shop_members`, `public.bookings`, `platform.memberships` and `public.reviews`, before update on `public.profiles`; `20261218000100`). **Built** (branch `platform/neon-2d-local-stack`, 8 Dec 2026; how-to `docs/platform/new-stack.md`; docs/PROGRESS.md "Neon PR 2d"): every function, relation, type, reference row and grant equals the replay apart from the allow-list (`packages/db/baseline/allow-list.mts`); no grant differs. Where reality differed from this row: PostGIS is 3.5.2 locally (no 3.5.7 package for Postgres 17); btree_gist and citext are created by the baseline, not the bootstrap; the reference rows are `stations`, `ranking_settings` and `vehicle_types` (the bike catalog insert copies rows and leaves none); three CHECK constraints print differently after the round trip (named). **Fixed after the coordinator's read (8 Dec 2026):** `service_role`'s three default privileges in `platform` are kept (point 12, corrected); the baseline test loads only the migrations the baseline supersedes; `authenticator`'s memberships are granted `with inherit false, set true`. **Merged as `5063b42` (PR 166) after Fable's MERGE.** Fable's F1 (default privileges in any schema or none), L1 (standalone enums and domains) and L2 (the refresh when a file ends the transaction) are closed in PR 2e; L3 is a stage 7 rule | 2a, 2b, 2c |
| 2e | **Harness and CI on both stacks**: `createUser`, client factories, the per-stack helper for the 14, `dbContainer`, default-grants test rewritten. **Built** (branch `platform/neon-2e-test-harness`, 8 Dec 2026; how-to `docs/platform/new-stack.md` › The app suites on the new stack; docs/PROGRESS.md "Neon PR 2e"). `MW_DB_STACK=new` runs every database test file of both apps on the new stack; the test setup's two files (the users stand-in with the four feeders, and point 7's grants as one file ready for 2f); the 14 through `platform_server` both through the API and in SQL (`asStackCaller()`); one named grant difference (`PRICE_WRITER_MEMBER`); a closed skip list (pg_cron and the `auth` schema only); two CI jobs beside the Supabase ones. **Two real differences found and fixed:** the ten currency keys refused a tenant's delete on the new stack (constraint triggers fire by name, and pg_dump re-creates constraints by name), fixed for both stacks by migration `20261219000100`; and the image's database was `en_US.utf8`, now libc `C.UTF-8`, Neon's stated default (open point 18 for the text order). Fable's F1, L1 and L2 on PR 166 closed with tests seen red | 2c, 2d |
| 2f | Point 7's Neon-only step (`packages/db/testing/test-setup/platform-server-grants.sql`, as PR 2e runs it locally) and its refusal test (`price-writers.test.ts`); **the grants snapshot and `newObjectProbe` (`baseline.stack.test.mts`) run against the Neon branch**; the branch's `datlocprovider`, `datcollate`, `datctype` and `datlocale` read back and compared with the local stack's (open point 18); **a test on the new stack: no function in `charge-writers.test.ts`'s list is executable by `authenticated`, except a named list (`revert_return` and the payment functions)**; the "nothing names `auth.`" and "nothing names `platform_server`" checks, the comparison job with its allow-list, the `db_schemas` read-back, the load on a Neon branch prepared in order, one migration through the runner answering via the Data API; **the Data API's schema refresh timed on the Neon branch straight after the baseline, with and without an `ANALYZE` first, and what the API answers meanwhile** (PR 2e: locally PostgREST answered 503 `PGRST002` while it was in its reconnect back-off after a first load that failed before the baseline, up to 8 s after the runner's `NOTIFY`; the cache query itself took 0.1 to 0.3 s and `ANALYZE` changed nothing; authenticator keeps its 8 s statement timeout, as on Neon). **Built in PR 2f (9 Dec 2026)**: the step is `supabase/neon-only/20261220000100_platform_server_grants.sql`; the six charge writers `authenticated` may still call are `record_deposit`, `record_payment`, `record_refund`, `write_off_credit`, `revert_return` and `restore_order` (it takes no amount); on Neon the refresh took 4.3 to 4.8 s with or without `ANALYZE` (0.6 s), the API never answered 503, and served the schemas 0.04 to 0.4 s after the refresh was sent (`docs/platform/migration-runner.md` › Proved on a Neon branch); the locale read-back found three providers (open point 18), and `20261220000200` makes `save_customer()` the same on all three | All of 2a to 2e |

Live is brought up to `main`, 2a and 2b included, at least two weeks before the cutover, on Mark's word (D1). **Monthly cost of stage 2: $0** (a Neon Free branch for the proof).

## 8b. Points 5, 10, 12: one key we own

**Status: Decided by Mark, 10 Dec 2026: K1 to K15 yes, as recommended** (§8b.8). Written 10 Dec 2026 from `main` at `9104c62` as a proposal; the words "recommendation" and "proposed" below are kept as written, and each is now decided as recommended. **The trials of §8b.10 are still trials:** a decision does not make one proven. Docs only: no code, no migration, no database, no console. **No vendor page was read for this section.** It rests on the documentation checks of 7 Dec 2026 (§8a points 5, 7, 10 and 12), the spike (`neon-spike.md`) and PR 2f's proof. Whatever those do not settle is a trial in §8b.10, and no trial item is treated as proven. It also covers point 7's open part: the service path for service code (a) and scripts (c).

**Trials, 10 and 11 Dec 2026 (step 4.0):** T1, T3 to T9 yes (T5 with a limit: the not-yet-friend state was not seen); T10 no (K1 covers it); T2 answered, and its answer changed K7 and K9's steps (Mark, 11 Dec 2026). Results under §8b.10; the sections below are corrected where a trial disagreed.

### 8b.1 The design in short

**Each environment has one ES256 key pair that we make and own. One small server-only module in `packages/db` (the signer) signs every token the Data API ever sees, and nothing else can sign.** Better Auth looks after sign-in and sessions and never holds the key. No token is ever sent to a browser.

| Token | `role` | `sub` | Lives | Signed when |
| --- | --- | --- | --- | --- |
| User | `authenticated` (a constant) | the signed-in user's id | 60 s | On each request, from the session the helper has just checked |
| Signed-out | `anon` | none | 10 min | When needed, kept in memory and signed again before it runs out |
| Service | `service_role` | none | 60 s | By service code, on each use (`createAdminClient()`, `bookOnline()`) |
| Staff price-writing call | `platform_server` | the staff member's id | 60 s (D5) | By the platform's server, after it has checked the session and priced the call |

Every token has the header `alg: ES256` and our `kid`, and the claims `role`, `iat`, `exp` and, for the two with a user, `sub`. Nothing else: no email, no name. A token with no `role` is never issued (it would run as Neon's `anonymous`, spike row 8).

**What the two stacks check (trials T1, T9 and T10, 10 and 11 Dec 2026).** Neon accepts a token with no `exp`. Neon accepts an `iat` or `nbf` in the future (the local stack refuses them). Neon refuses a token with no `kid` (the local stack accepts it, checking it against every key in the set, which is harmless while every key in the set is ours). Both refuse a trusted key under the other key's `kid`. Expired tokens get about 25 s of slack on Neon (about 30 s locally), so a 60 s token really lives up to about 85 to 90 s. Neither checks `aud` or `iss` (T10). A token with no `role` runs as Neon's `anonymous` role, stopped only by grants. **The signer always sets `kid`, `iat` and `exp`, never `nbf`, with a test for each, and never relies on any database checking `iat`, `nbf`, `aud` or `iss`.** Tested per signing function with a fixed clock: `exp` and `iat` are whole seconds; `iat` is now; `exp − iat` is exactly the token's lifetime (60 s; 600 s for `anon`). **The signer refuses to return a token whose `exp` is further ahead than its lifetime.** The kept `anon` token is never handed out after its re-sign time (a minute before it runs out), with a test.

**What a signed-in page costs:** the helper checks the session cookie (point 12: no database call while the cookie cache is fresh), the factory asks the signer for a user token (a local signature, well under a millisecond *(inference)*), and the Data API checks it against our public key. One round trip to Singapore for the data, none for sign-in.

### 8b.2 What was checked in the repo (10 Dec 2026)

- **Who uses which client factory** (`grep` over `apps/` and `packages/booking`): `@mango/db/platform-server` 51 files, `/server` 19, `/admin` 13, `/public` 1, and **the browser client (`/client`) 1: `apps/marketplace/components/photo-picker.tsx`, which uses it only for `.storage` uploads.** Stage 6 moves those uploads to R2 behind server-made upload addresses. So after stage 6 no browser code calls the database, and none needs a token.
- **No library is needed to sign.** `packages/db/stack/neon.proof.test.mts` already signs ES256 tokens with `node:crypto` from a P-256 private JWK (`NEON_PROOF_JWT_PRIVATE_KEY`, `NEON_PROOF_JWT_KID`), and Neon's Data API accepted them (PR 2f).
- **The local stack checks tokens another way than Neon will.** Its PostgREST takes an HS256 shared secret (`PGRST_JWT_SECRET` in `packages/db/stack/compose.yaml`, with a committed local default), and `packages/db/testing/stack.mts` signs HS256. Live will check ES256 against a public key. Until the local stack does the same, no test in CI runs the algorithm live depends on. **Done in step 4.1 (§8b.11):** the local stack and CI check ES256 against a key set made at each start.
- **PR 2f's throwaway branch read its public key from a secret GitHub gist** (`NEON_PROOF_JWKS_URL`). That was right for a throwaway and is not a home for live's (§8b.7).

### 8b.3 Point 10: one Better Auth for two apps, or two

| | Option | For | Against |
| --- | --- | --- | --- |
| (a) | Two Better Auth instances, each with its own key set (the JWT plugin's keys, kept in a database table) | Nothing of ours to build | Two key sets for the Data API to trust; the private keys sit in the database, inside the restore window and every dump; the `anon`, `service_role` and `platform_server` tokens still need a key of our own, so it would be three |
| (b1) | One user table; an instance in each app; **both sign through our signer with Better Auth's JWT plugin** (`jwt.sign` and `jwks.remoteUrl`, the lean of 7 Dec) | One key. Better Auth's own token route works | The plugin adds a route that hands a token to the browser, which nothing needs; `definePayload` is one more place where a role could be set wrongly |
| **(b2)** | **One user table; an instance in each app; no JWT plugin. Our helper reads the checked session and asks the signer for the token** | One key, one place a role is written, no token route, no key or key table in Better Auth. The least code | We write about 60 lines of signing ourselves (already written once, in the proof test) |
| (c) | One sign-in service on one domain for both brands | One instance | Cross-domain cookies for two brands are not documented (§8a point 10); a shop's staff would sign in on another brand's address |

**Recommendation: (b2).** The reasons:

1. **A role is written in one file.** The signer exports four functions, one per row of the table above, and no function that signs arbitrary claims. `role` is a constant inside each. The spike's third forgery (an update-user request carrying a role field) cannot matter, because nothing reads a role from a user row.
2. **The user's id cannot be typed in.** The two functions that take a user take the helper's checked session object, not a string, so app code cannot sign for an id it made up *(a build detail for the review of step 4.1)*.
3. **Better Auth can be upgraded or replaced without touching the access model.** It answers "who is signed in"; what the database trusts is ours.
4. **One key for both apps is no wider than today.** Each site already holds the Supabase service-role key, which opens everything. Giving each app its own key would not narrow that, because the marketplace needs `service_role` too (online bookings, its admin pages). So: one key per environment, in both sites.

**One user table for both brands** (`platform.users` and Better Auth's tables, §8a point 4): a person is one user whether they book on Moto Mangos or work in a shop. Each app keeps its own cookies, its own emails and its own callback addresses (C4 item 2). **One LINE channel and one Google client per environment, as today** (one Supabase project holds one of each): LINE's user id is given per LINE provider, so two channels under different providers would make two users of one person, and LINE gives no email to match them by.

**Confidence medium.** The riskiest assumption is still the trial of §8a point 10: two instances writing to one set of tables at once.

### 8b.4 Point 5: where the `role: anon` token is signed, and how long it lives

| | Option | For | Against |
| --- | --- | --- | --- |
| (a) | Signed on every request, short-lived | Never expires unseen | A signature on every signed-out request (cheap, but needless) |
| (b) | One long-lived token signed once by a script and kept in each site's environment (the lean of 7 Dec) | Works in a browser, as Supabase's anon key does | It runs out silently unless a calendar says otherwise; every key rotation needs a new token in two sites; the old key must stay trusted for as long as any page holding the old token might be open |
| (c) | Signed by Better Auth for a pseudo-user | None | A fake user in the users table |
| **(d)** | **Signed by the signer when needed, 10 minutes, kept in memory and signed again a minute before it runs out** | No stored token, nothing to expire unseen, nothing to do at a rotation. Works at build time too (static pages), since the build has the key | The token cannot be given to a browser: but §8b.2 shows no browser needs one |

**Recommendation: (d). This changes the earlier lean (b).** (b) was chosen when the anon token looked like Supabase's anon key, a value the browser holds. The count in §8b.2 shows that after stage 6 the browser client has no caller, so the reason for a long-lived token is gone, and with it the runbook's calendar line and the expiry check. **It also makes rotation short:** with (b) the old key stays trusted for weeks; with (d) the longest-lived token in existence is 10 minutes old.

**It needs one rule, which is decision K3 below: browser code never calls the Data API and never holds a token.** After stage 6, ESLint refuses an import of `@mango/db/client` in both apps. If a later feature wants to read from the browser (it would also need Realtime-style code, which the "do not start using" list already keeps out), it asks first.

**Confidence medium-high.** What could prove it wrong: the clock-skew trial (a 60-second token refused because Neon's clock and Netlify's differ), which would lengthen lifetimes, not change the design.

### 8b.5 Point 12: the session check on every request

| | Option | Cost | What a revoked session can still do |
| --- | --- | --- | --- |
| (a) | **Better Auth's cookie cache**: the session is read from a signed cookie; the database is asked only when the cache has run out | No database call on most requests | Up to the cache's age |
| (b) | Ask the database on every request | One more round trip to Singapore on every page (about 250 ms from US East today, spike row 1), over Better Auth's own connection | Nothing |
| (c) | Sessions held only in the cookie, none in the database | None | Everything until the cookie runs out: a session cannot be revoked |

**Recommendation: (a), with a cache age of 5 minutes, and the user token signed by our signer for 60 seconds.** (b) fails Mark's limit ("no other performance loss"); (c) loses "sign this person out now".

- **How long a disabled or signed-out-elsewhere user can go on: about 6 minutes at most** (5 for the cache, 1 for a token already signed). Today on Supabase it is up to an hour (§8a point 4, L2), and the earlier text of this plan said 15 minutes. The other guards do not wait for the cache: disabling removes the memberships, so the RLS helpers find nothing at once, and `refuse_disabled_user()` refuses that user's writes (L2).
- **Some actions ask the database every time**, whatever the cache says: changing a password or an email, linking a provider, and anything that changes who has access (inviting or removing a team member, changing a role, the platform admin pages). The helper gets one function for this ("a fresh session, or refuse") and those actions call it. *(Better Auth's way of skipping the cache for one call is to be checked against its docs in step 4.3.)*
- **This replaces the 900 s in "Stage 4 in detail".** That was the life of the token Better Auth's own route gave out in the spike. With the signer, a token is made for the request in hand and has no reason to outlive it.

**Better Auth reaches the database by a direct pooled connection, not through the Data API** (as in the spike: its own schema, under its own login role that can read and write nothing else). That is a second database secret in each site, beside the signing key. It is used at sign-in, at sign-out and when the cookie cache has run out; `pg` is already a dependency (D6).

**Confidence medium.** Trial (step 4.0 and again in 4.7): page timings with the switch on and off from the same region, inside decision 13's line, with the first request after the cache has run out measured separately.

### 8b.6 Point 7's open part: the service path

**(a) Service code uses a `service_role` token from the signer, 60 seconds, through the same Data API client.** `createAdminClient()` keeps its name and its callers (13 files, plus `bookOnline()`); only its inside changes. One data path, so the same error codes, `exactlyOne()`, the 8-second timeout and `try_again` (§8a point 7). 3M's `marketplace_api` uses the same.

**(c) Scripts connect directly and never hold a signing key.** The seed, the copy, the cutover's checks and the migration runner use a database address from an env file that is never committed; a script that must act as the service role does `set local role service_role` inside a transaction (spike row 8: it works, and the role is gone at commit; never a session `set`, which leaks through the pooler). The one exception is a test that must go through the Data API against a throwaway or staging branch (`neon.proof.test.mts`), which uses that environment's own key from an env file, never live's.

**What follows for stage 5** *(a note for its plan, not part of stage 4)*: the smoke checks that must go through live's Data API (no token answers 401; an anon read; `statement_timeout` as each role; one of the 14 refused with a user's own token) run **inside the platform app**, behind a platform-admin page, so live's key is never copied to a laptop to run them. **That page also shows the `kid` the platform signs with, and Moto Mangos shows its own in a matching place** (an admin-only page or a health check): a `kid` is public, and a rotation reads it on both apps before the old entries are deleted (§8b.7). And the data path may send a call again once, with a new token, when the Data API refuses the token. **401 `PGRST301` and `PGRST303` are retried for any method. A 400 with no error code (Neon's answer to a token whose `kid` it does not hold, "jwk not found") is retried only for `GET` and `HEAD`, never for a write (`POST`, `PATCH`, `PUT`, `DELETE`, and every RPC call).** The trials prove that nothing runs before the refusal for the two 401s and for "jwk not found" only; they do not show that "jwk not found" is the Data API's only 400 without a code, so a write is never sent twice on one. By status and code, never by message. That is what makes a key rotation invisible to reads; a write refused that way during a rotation is answered "try again". **A trial for stage 5's plan lists every 400 without a code the Data API gives** (an unknown `kid`, a malformed token, a bad header, a bad query, a bad body, a refused role), and the retry rule is checked against what it finds. **A 500 is never retried:** it may come after a write has run, so sending it again could write twice (one 500 was seen in the trials, §8b.10).

**Recommendation: (a) and (c) as written. Confidence medium-high**: both halves were run in the spike.

### 8b.7 The key: where it lives, how Neon reads it, how it rotates

**The key.** One P-256 key pair per environment: **local and CI, staging, live. Never the same key in two environments**, so a staging token can never open live. The private half is one line of JSON (a JWK, as PR 2f's is) with a `kid` that names the environment and the month it was made.

**Where the private key lives (never in the repo).**

| Environment | Where | Who makes it |
| --- | --- | --- |
| Live | **Three places only:** the production environment of each of the two Netlify sites, and Mark's password manager. Not on a laptop's disk, not in CI, not in a GitHub secret, not in a chat, and no AI session ever sees it | **Mark**, with a small script that prints a new pair to the screen and writes nothing |
| Staging | The two sites' non-production environment (previews and branch deploys), and the git-ignored env file of whoever runs a proof test against staging | Mark or a build session |
| Local, CI | Made new each time the stack starts, in a git-ignored file; nothing is committed, the test default included | The stack's start script |

The variable has no `NEXT_PUBLIC_` name, is read in one file (`packages/db`'s signer, `server-only`), and ESLint refuses a read of it anywhere else. **A preview deploy of a PR holds staging's key**, as it holds staging's service-role key today: a PR's code can do anything to staging, which is why staging has no real data.

**The other secrets stage 4 adds to each site** (each per environment, none in the repo): Better Auth's own secret (it signs the session cookies; one per app, so the two brands' cookies are separate); Better Auth's database address (its login role's password); the Google and LINE secrets (moved from the Supabase dashboard); the Resend key.

**How Neon's Data API gets the public key.** Neon is given an address and reads the key set (a JWKS) from it (§8a point 5). **Whoever can change what that address serves can add a key of their own and sign `service_role`: the address must be guarded as closely as the private key.**

| | Where the JWKS is served | For | Against |
| --- | --- | --- | --- |
| (a) | A secret GitHub gist (PR 2f) | Free, no deploy | The database's root of trust would be one person's GitHub account; no review, no record of who changed it; the address is not ours |
| **(b)** | **The platform site, at `/.well-known/jwks.json`, a static file built from an environment variable** | Guarded by the same Netlify access that guards the private key, so no new place to protect; our own address; no function runs to serve it, so no credits; the variable can hold two keys during a rotation | A change needs a redeploy. The route must be public: `proxy.ts`'s `publicPaths` gains it, and Netlify's team-login protection must be off for it (spike point 16) |
| (c) | A file in an R2 bucket | Does not depend on a deploy | A third account whose write access would equal the database's keys; R2 only arrives in stage 6 |
| (d) | A file committed to the repo and served by the app (a public key is not a secret) | Every change is a reviewed PR | A rotation would need a PR and a "publish"; too slow when a key has leaked |

**Recommendation (10 Dec 2026): (b). Decided by Mark, 11 Dec 2026, after trial T2: (b) on both sites.** Both apps serve the same public key set at a versioned path (`/.well-known/jwks/<version>.json`, the version a name held in the variable beside the keys), each as **a static file written at build time from that site's environment variable**: no function serves it, so a flood of unknown-`kid` tokens costs no function call, and the route has no code to fail at request time. **Both addresses are registered with Neon for each environment**: staging's two sites for staging's project, the two production addresses for live's. The local stack and CI hand PostgREST the key set as a setting (it needs no address; PostgREST matches several keys by `kid`, trial T9), and step 4.1 moves them from the HS256 secret to it.

**Why both sites (trial T2, 10 and 11 Dec 2026).**

- Neon keeps the keys it has read for each registered address, on several instances, and reads an address again only when a token names a `kid` that the instance answering does not hold. A new key is taken up at once (1 s in T1). No expiry by time was seen: a removed key, still in use, was accepted 3,596 s later.
- **If that read fails, every key from that address is refused until a read succeeds.** With the address answering 404 and only held keys in use, Neon went on accepting them (10 minutes of calls every 2 s; 120 s idle). One token with an unknown `kid`, which anyone can send without any secret, made Neon read the address; after that the held key was refused 60 of 60 and still 20 of 20 five minutes later. Once the address answered again, the key was back within 2 s (20 in a row by 14 s).
- **A redirect is an outage.** Neon does not follow 301 or 302: a key served behind a redirect was never accepted (180 s), and the read through the redirect counted as failed, so a held key was refused 10 of 10.
- **With two addresses registered, one down does no harm.** Neon took a second entry (201) and used keys from both. With the first address down: held keys 30 of 30, an unknown-`kid` burst followed by 60 of 60, 120 s idle 20 of 20, and a refresh made while it was down 60 of 60. The same with the second address down.

So the Data API needs at least one of the two sites to answer its key file with 200.

- **Both routes are part of the database's trust root** (Mark, 10 and 11 Dec 2026). A merged change to either could make it serve an extra key, and whoever holds that key's private half could then sign `service_role`. So: **any change to either JWKS route, or to how it is built, gets a Fable review before merge**, however small, as risky code does under Mark's rule of 30 Nov 2026. Step 4.1 adds tests that **each route serves exactly the keys in its variable and nothing else** (the same number, the same `kid`s, the same key material, and no private part), that **each registered address answers 200 with no redirect**, **the build is refused if the variable does not parse** as a key set, rather than serving an empty or partial one, and **the build is refused unless the private key's public half, under the same `kid`, is in a file that build serves** (the current version's or the previous one's). **Every read-back during a rotation compares both sites' files with the intended set** (the same `kid`s, the same key material), never each site with its own variable.
- **The platform has no domain of its own yet** (its product name is not chosen). Neon is given the addresses the sites answer on directly, with no redirect, and the addresses are registered again when a domain is chosen. **The runbook says: never change either site's domain or the key file's path without registering the new address with Neon first.**

**Rotation.**

*When:* once a year; when anyone who could read a site's environment variables leaves; at once on any suspicion.

*How a key leaves Neon (T2).* **A key is removed only by moving the set to a new address.** Serving the set without the old key at the same path does not remove it (still accepted after an hour); nor do the Data API refresh (`PATCH …/branches/{branch_id}/data-api/{database_name}` with the body `{}`: 0 of 3 clean runs within 10 minutes, though 2 early runs dropped it), deleting and re-adding the entry at the same address (2 runs of 10 minutes), DDL, or `notify pgrst`. Registering a new address and deleting the old entry dropped the old key for good in 34 s, with no request refused. (Switching the Data API off and on did it in 37 s; heavier, not needed.)

**Every "accepted" or "refused" check during a rotation is made over at least 60 calls, never one:** Neon caches keys on several instances, and one call shows one instance.

*The routine way, with an overlap (about an hour, nobody notices):*

1. Mark runs the script: a new pair, a new `kid`. The private half goes into his password manager.
2. The public half is added to the JWKS variable on both sites, which now holds two keys, at the same path. Deploy both. Read both addresses back and compare both sites' files with the intended set (the same `kid`s, the same key material): 200, no redirect. (No running site holds the new private key yet, and none may sit on a laptop (K8), so no token signed by it can be checked here.)
3. The private-key variable is changed on one site, and that site is deployed (its build is refused unless its file serves the new key's public half under the same `kid`). Check it over 60 calls (the admin page of §8b.6, or Moto Mangos' matching place): its calls through the Data API answer, and it shows the new `kid`. Then the other site the same way. From now every new token is signed by the new key.
4. Fifteen minutes later (longer than any token lives), the old key leaves, in this order:
   1. Deploy both sites serving the new set (the new key only) under **a new version name**, so at a new path; the old path is still served, with its old set.
   2. Read both new addresses back: 200, no redirect, and both sites' files equal to the intended set (the new key only).
   3. Register both new addresses with Neon.
   4. Read the `kid` each app signs with, on both apps: the new one.
   5. Delete the old entries.
   6. Read Neon's entry list back: exactly the two new addresses. With that and step 2, no address Neon reads holds the old key, so the old key is refused: it is checked by these read-backs, not by signing a token with it (nobody holds it any more). About a minute later, over 60 calls each, both apps' calls through the Data API still answer.
   7. A later deploy removes the old file.

**The old path keeps answering 200, with its old set, until the old entries are deleted.** If a deploy dropped it before the new addresses were registered, Neon's registered addresses would answer 404, and one unknown-`kid` token would then refuse every key (T2). So the build can serve the previous version's file beside the current one (decided in step 4.1: the variable names the previous version, `MW_JWKS.previous`, §8b.11), and only a later deploy, after the old entries are gone, removes it.

*The emergency way (a key may have leaked)*, in this order:

1. Mark runs the script: a new pair, a new `kid`.
2. Deploy both sites with the new set (the new key only) at a new path; the old path is still served; the private key is not changed yet.
3. Read both new addresses back: 200, no redirect, and both sites' files equal to the intended set (the new key only).
4. Register both new addresses with Neon.
5. Switch the private-key variable on one site and deploy it; check it over 60 calls (its calls through the Data API answer, and it shows the new `kid`); then the other site the same way. Neon reads the new key from the new addresses the first time a token names it.
6. Once both deploys are live and both apps show the new `kid`, delete the old entries.
7. Read Neon's entry list back: exactly the two new addresses. With step 3, that is the check that the old key is refused, not a token signed with it.
8. A later deploy removes the old file.

No request is refused in this order; the old key stays trusted for about the length of one deploy after step 4. **If the key is known to be in use by someone else, do step 6 straight after step 4** (and step 7 with it): then every call is refused until step 5's deploys are live (minutes), and the old key is dead about 35 s after step 6. Mark chooses at the time. Then find out what else the leak exposed: the other variables in the same site are rotated too.

T1 passed (10 Dec 2026): Neon accepts two keys in one set, so the routine way keeps its overlap.

**What happens to sessions.**

| What changes | Sessions | Data API tokens |
| --- | --- | --- |
| The signing key, routine | **Untouched. Nobody is signed out.** Sessions are Better Auth's rows and cookies, which the signing key has no part in | New ones come from the new key at once; old ones are accepted until they run out (10 minutes at most) |
| The signing key, emergency | Untouched | Tokens signed by the old key are refused about 35 s after the old entries are deleted. In the normal order (§8b.7) no request is refused; if Mark deletes the old entries before the new private key is live, every call is refused until the deploys are live (minutes) |
| One app's Better Auth secret | **That app's users sign in again** (their cookies no longer check). The other app is untouched. *Needs a trial (T7)* | Untouched |
| "Sign everyone out now" | Delete Better Auth's session rows through our own function; within the cache's 5 minutes every cookie is refused | Untouched (60 seconds left at most) |
| The cutover (§7.6 step 8) | Everyone signs in again once: sessions do not move from Supabase. Passwords do | First issued then |

### 8b.8 Decisions (Mark, 10 Dec 2026)

**Decided by Mark, 10 Dec 2026: yes to all fifteen, as recommended.** (As asked: each could be answered yes or no; a "no" to K1, K2 or K3 would have reopened the design.)

| # | Decision | Recommended | Mark, 10 Dec 2026 |
| --- | --- | --- | --- |
| K1 | **One ES256 key pair per environment (local, staging, live), the same key in both apps, signing all four kinds of token.** Never the same key in two environments | Yes | **Decided: yes** |
| K2 | **Better Auth never holds the key: no JWT plugin and no token route.** Our signer in `packages/db` makes the token from the session the helper has checked (point 10, option b2) | Yes | **Decided: yes** |
| K3 | **No token is ever sent to a browser, and browser code never calls the Data API.** After stage 6 (the photo picker), ESLint refuses the browser client | Yes | **Decided: yes** |
| K4 | **The `anon` token is signed on the server when needed and lives 10 minutes; there is no long-lived anon token in any environment variable** (point 5, option d; this changes the earlier lean) | Yes | **Decided: yes** |
| K5 | **User, `service_role` and `platform_server` tokens live 60 seconds**, in place of the 900 s in "Stage 4 in detail" (120 s if the clock trial needs it; `platform_server` stays at 60 or less, D5) | Yes | **Decided: yes.** T3 (11 Dec 2026): 60 s holds, 4,000 of 4,000 |
| K6 | **The session check uses Better Auth's cookie cache with an age of 5 minutes** (point 12, option a), and the actions named in §8b.5 always ask the database. A disabled user can go on for about 6 minutes at most | Yes | **Decided: yes** |
| K7 | **Neon reads the public key from the platform site, at `/.well-known/jwks.json`, built from an environment variable.** Not a gist, not R2, not a committed file | Yes | **Decided: yes. Amended by Mark, 11 Dec 2026, after T2: both apps serve the same set at a versioned path, as a static file written at build time from the variable (no function serves it); both addresses are registered with Neon for each environment; both routes are trust-root routes, Fable-reviewed in 4.1** (§8b.7) |
| K8 | **Live's private key exists in three places: the two Netlify sites' production environment and Mark's password manager. Mark makes it himself; no laptop file, CI, GitHub secret or AI session ever holds it** | Yes | **Decided: yes** |
| K9 | **Rotation: once a year, when anyone with access to a site's variables leaves, and at once on suspicion; the routine way has an overlap and signs nobody out** (§8b.7) | Yes | **Decided: yes. Steps changed 11 Dec 2026 (T2): a key is removed by serving the set at a new path on both sites, registering both new addresses, then deleting the old entries; never by a refresh** (§8b.7) |
| K10 | **Service code uses a 60-second `service_role` token through the Data API** (point 7 a) | Yes | **Decided: yes** |
| K11 | **Scripts connect directly and never hold a signing key**; `set local role service_role` inside a transaction where needed (point 7 c). Proof tests against staging or a throwaway branch use that environment's key only | Yes | **Decided: yes** |
| K12 | **`better-auth` may be added as a dependency of `@mango/db`, and nothing else for this stage**: signing uses `node:crypto` (no `jose`), the connection uses `pg` (D6). Decision 7 chose Better Auth; this is the "ask before adding a dependency" | Yes | **Decided: yes** |
| K13 | **One LINE channel and one Google client per environment for both apps, as today**; the new callback addresses are added to them (§7.6 "Before the day" step 3) | Yes | **Decided: yes** |
| K14 | **Stage 4 is built in the eight steps of §8b.9: every step an Opus build, Fable reviews on steps 4.1, 4.2, 4.3 and 4.5, and one Fable check of the whole stage at 4.7.** This replaces "Fable build" in the stage table | Yes | **Decided: yes** |
| K15 | **Step 4.0's trials may use throwaway things, removed afterwards and listed in the write-up:** a Neon Free branch, a LINE test channel, a Google test client, and draft deploys of a throwaway Netlify site (as the spike did). Never staging's data, never live | Yes | **Decided: yes** |

Not asked here, because it belongs to stage 5's plan: the admin page for live's smoke checks and the retry on 401 (§8b.6).

### 8b.9 Stage 4 build outline

**Every step is an Opus build** (Mark's rule of 30 Nov 2026: sign-in and tokens decide who may see what). **Fable's time goes to four reviews and one closing check**, each of a diff, not a build. Every step merges with the switch off; `main` runs on Supabase throughout. Tests are written and seen red first, as in stage 2.

| Step | PR content | Build | Fable review | After |
| --- | --- | --- | --- | --- |
| 4.0 | **Trials** (§8b.10), on throwaway resources (K15). **Mark makes the LINE test channel, the Google test client and the throwaway Netlify site himself and signs in to each; the build chat asks him when it reaches them and never creates accounts.** Output on `main`: a write-up with a yes or no on each, and this section corrected where a trial says otherwise. The code is kept at a tag, not on `main` | Opus | None, unless a trial fails and the design must change: then a short Fable read of the change | Mark's answers to §8b.8 |
| 4.1 | **The signer and the key's plumbing.** `packages/db`: the signer (`server-only`; four functions, constant roles, the lifetimes of §8b.1, no function that signs arbitrary claims; the user functions take the helper's session object). The JWKS file in both apps (a static file written at build time from the variable, at a versioned path) and each app's `publicPaths` entry, **with a test that each serves exactly the keys in its variable and nothing else, a test that each registered address answers 200 with no redirect, a test that a build with a previous version serves both files (the previous and the current, each with its own set), a build that is refused if the variable does not parse, and a build that is refused unless the private key's public half, under the same `kid`, is in a file that build serves (current or previous version), with a test** (§8b.7; from here on, any change to either route or to how it is built gets a Fable review). The script that prints a new key pair. **The local stack and CI move from the HS256 secret to an ES256 key set made at start**; `testing/stack.mts` signs through the same code. ESLint: the key's variable and `node:crypto`'s signing are read only in the signer. Tests: the 17 forgeries of T9 (§8b.10, results), each refused by the local PostgREST; each role's token runs as that role; `platform_server` and user tokens carry the right `sub`; **the signer always sets `kid`, `iat` and `exp` and never `nbf`, a test for each** (Neon accepts a token with none of them, §8b.1); **per signing function, with a fixed clock: `exp` and `iat` are whole seconds, `iat` is now, `exp − iat` is exactly 60 (600 for `anon`); the signer refuses to return a token whose `exp` is further ahead than its lifetime; the kept `anon` token is never handed out after its re-sign time.** The forgery tests sign through a helper that signs any claims, kept under `testing/` with its own key, which no app can import (ESLint). Each test says which stack's behaviour it pins where the two differ (no `kid`; a future `iat` or `nbf`) | Opus | **Yes: the whole diff,** both JWKS routes included. It is what the database trusts | 4.0 |
| 4.2 | **Better Auth's tables, its login role and our functions.** One migration, written once for both stacks: Better Auth's tables from its generated SQL, in a schema of their own (not `auth`, which is Neon's), uuid ids, **no grant to any API role**; `platform_private` functions for the link (D3: upsert our row and the profile, carry an email change, `.invalid` stored as null, refuse a disabled user), for disable (delete that user's sessions, L2) and for wipe (L3). The bootstrap gains Better Auth's login role; its grants are a Neon-only step (as `platform_server`'s are), since the role does not exist on Supabase. `default-grants.test.ts`, the grants snapshot and INTEGRATION.md §1 gain the new tables. No lock-order change: the link and the disable take one `platform.users` row and nothing else (the line 2b added). **Built (branch `platform/neon-4-2-better-auth-tables`, 11 Dec 2026; docs/PROGRESS.md "Neon step 4.2"):** schema **`better_auth`** (the trials' name; `auth` is Neon's and Supabase's, `public` and `platform` are served by the Data API); the four tables from `better-auth` 1.7.28's own planner (`packages/db/better-auth/generate-sql.mts`), names qualified, nothing else changed, and Better Auth's planner finds nothing to add against them (`better-auth.stack.test.mts`); `platform_private.link_user(uuid, text, text)`, `disable_user(uuid)`, `wipe_user(uuid)`, executable by `better_auth_login` alone on the new stack and by nobody but the owner on Supabase; the login role in the bootstrap (login, no password in the file, `search_path = better_auth`), its password from the environment (locally the image's `better-auth-login.sh`; on Neon the owner role, `docs/platform/new-stack.md`); its grants and P1's revoke in the Neon-only step `20261221000200`. **Neon proof items for step 4.2 (not provable locally):** (a) after `20261221000200`, Neon's own `authenticator` still loads the schema cache and serves `public` and `platform` for `anon`, `authenticated` and `service_role`; (b) a token with no `role` (Neon's `anonymous`) is refused on `public.slugify()`; (c) `neon.proof.test.mts`'s grants and other-grantee checks pass with the step's lines; (d) the bootstrap run again on the Neon database makes `better_auth_login` (Neon gives the owner role, its maker, an ADMIN-only membership, which the checks allow), and the password the owner sets meets Neon's password rules; (e) Better Auth connects as `better_auth_login` through Neon's pooled address and finds its tables by the role's search path (a role setting, which Postgres applies when a connection opens as that role; to be seen through Neon's pooler, and if it is not applied, step 4.3 sets the search path on its pool as well) | Opus | **Yes: the migration, the role's grants and the three functions** | 4.0; K12 |
| 4.3 | **Better Auth behind the helper, in the platform app, switch off.** The instance's configuration lives in `packages/db` and the app passes in its brand (emails, addresses). Email and password (**passwords copied from Supabase are bcrypt and must still check**; tested with a hash made by Supabase), the email link, `requireEmailVerification`, emails through Resend, the session-create before-hook calling the link and refusing on failure (D3; **the hook reads the new user through Better Auth's own adapter in its context**, because at sign-up the user's row is not yet committed and another connection cannot see it, T6), the cookie cache (K6) and the "fresh session" function, `getSessionUser()` feeding the signer. `proxy.ts` lets Better Auth's route through (C4 item 1). One server-side switch chooses Supabase or Better Auth inside the helper; no caller changes. Tests at the helper's level against the local stack: sign up, verify, sign in, then a PostgREST call as that user in which RLS sees the right user | Opus | **Yes: the instance's configuration, the hook and the switch** | 4.1, 4.2 |
| 4.4 | **The same in Moto Mangos.** Its own instance, cookies and emails on the same tables (the trial of point 10, now as a test: a sign-up in each app, and the same person in both, makes one user); `syncRoleAfterSignIn()` in the session-create hook beside the link (C4 item 4, L5); `/auth/callback` and `/auth/confirm` kept | Opus | A short read of what differs from 4.3 (the role sync) | 4.3 |
| 4.5 | **Google and LINE, both apps.** Our own HS256 check of LINE's ID token (spike point 15), tested with a wrong signature; **a LINE user with no email gets the placeholder in Better Auth's table and null in ours, deliberately** (Better Auth's LINE provider refuses such a user with `email_not_found` by default, T5; the trial did it with the provider's `mapProfileToUser` option, a placeholder from LINE's `sub` ending in `.invalid`), **with a test**; **accounts are joined by email only when the provider says the email is verified, never for LINE**; `bot_prompt` on Moto Mangos (C4 item 3): **`aggressive`** (a separate add-friend screen after consent, T5) **unless Mark chooses `normal`** (a toggle on the consent screen itself), sent through `additionalParams`; **the Official Account must be linked to the LINE Login channel for either to show** (nothing showed before the link); the callback addresses. **Added 11 Dec 2026 (Mark, in the step 4.1 PR; plan text, built here in 4.5):** (1) *Fable's note A:* accounts are joined by email **only when the existing user's email is verified too**, not only the incoming provider's. The sequence it stops: a LINE user (or an unverified email-and-password sign-up) holds an address *e* that nobody proved; the real owner of *e* later signs in with Google (verified *e*) and must not be joined into that account. A test for each route (the earlier user made by LINE with *e*, and by an unverified email sign-up with *e*): the Google sign-in does not land in the earlier user. Not yet checked whether Better Auth 1.7.28 already refuses this. (2) *Fable's note B:* an address ending in `.invalid` is refused at email sign-up, at the email link, at password reset and at a change of email, and no mail is ever sent to one; a test for each. (3) A LINE user who has since set a real email keeps it on their next LINE sign-in (the placeholder mapping must not overwrite it), with a test | Opus | **Yes: the LINE check, the rule for joining accounts** (a wrong join hands one person's account to another) **and the no-email case** | 4.3, 4.4 |
| 4.6 | **Scripts and the test harness.** `createUser` on the new stack makes a real Better Auth user in place of the users stand-in (PR 2e); the seed; the user-removal script uses our disable and wipe, never Better Auth's `deleteUser` (D4). Tests: a disabled user's session is refused within the cache's age, and their next sign-in is refused | Opus | Only the disable and wipe tests' results, with 4.7 | 4.3 |
| 4.7 | **Close the stage.** Playwright sign-in for every method on both apps with both switches on, which **needs stage 5's factories merged** (with only stage 4's switch on, the pages have no data path to the new stack); page timings (point 12's trial); the runbook: making the key, where it lives, registering both JWKS addresses with Neon (and never changing a site's domain or the file's path without registering the new address first), the rotation steps in §8b.7's order (the new path served and read back, both new addresses registered, and for an emergency the new private key live, before the old entries are deleted; the old file removed only by a later deploy; **after a rotation, never publish, or roll back to, a deploy built before the private key was switched**; **every deploy of a rotation is started with the site's build hook or "Clear cache and deploy site", never a plain "Deploy site"**; **a rotation is deployed only through the build hook or Clear cache and deploy site; a plain Deploy site can skip the build** (Fable's review of the step 4.1 PR); each deploy is read back with `packages/db/jwks/check-addresses.mts`, §8b.11), **once the Neon switch is on for a site, an absent `MW_JWKS` refuses that site's build too** (until then an absent variable only warns: Mark, 11 Dec 2026, §8b.11), the Netlify protection check (spike point 16), the secrets each site needs. The write-up for this plan and `docs/PROGRESS.md` | Opus | **Yes: one check of stage 4 as a whole against its "done when"** (§7.5 row 4) | 4.4 to 4.6, and stage 5 |

**Not in stage 4:** the data path's factories and the stray `@supabase/*` files (stage 5); building Better Auth's rows from `auth.users` and `auth.identities` at the cutover (stage 8's copy script, §7.6 step 3; step 4.3's bcrypt test is what proves the copied passwords will check); staff 2FA (decision 15, after the move).

**Order with stage 5.** Steps 4.1 and 4.2 unblock stage 5: its factories need the signer and nothing else from stage 4. So stage 5 can be built beside steps 4.3 to 4.6. **4.7 needs only steps 5.1 (the factories) and 5.2 (the built-app set-up)**, not the whole of stage 5, so stage 4 can close before 5.3 to 5.6 are done; stage 5 closes at its own step 5.7 (§7.5, "Stage 5 build outline", 12 Dec 2026). *(Was: "and 4.7 closes both".)*

**Monthly cost of stage 4: $0** (Better Auth runs in the apps; Resend and Neon stay on their free tiers; the trials use free things).

### 8b.10 Trials (step 4.0)

Each gets a yes or no in the write-up. **Results, 10 and 11 Dec 2026: below the table.**

**Who makes the throwaway things (Mark, 10 Dec 2026).** **Mark makes the LINE test channel, the Google test client and the throwaway Netlify site himself, and signs in to each.** The build chat asks him when it reaches the trial that needs one, and waits; **it never creates an account, a channel, a client or a site.** Mark removes them afterwards from the list in the write-up, as with the spike's clean-up list.

| # | Trial | If it fails |
| --- | --- | --- |
| T1 | Neon's Data API accepts a JWKS holding two keys, and a token signed by either (§8a point 5's open item) | Two addresses registered at once; failing that, rotation without overlap (§8b.7) |
| T2 | How long Neon keeps a key set, what makes it read again, what happens while the address cannot be reached or answers with a redirect | Both sites serve the file; the runbook gains the step that forces a read |
| T3 | A 60-second token, signed on a Netlify function, is accepted every time over a few thousand calls (clock difference), with no `nbf` claim | 120 seconds (K5) |
| T4 | Two Better Auth instances on one set of tables: a sign-up in each at once; the same Google account in both makes one user (§8a point 10) | Reopen point 10 |
| T5 | LINE's `bot_prompt` reaches the consent screen as `additionalParams` (C4 item 3) | The Generic OAuth plugin's `line()` helper |
| T6 | The session-create before-hook can refuse a session, and a refused sign-in leaves no session row (D3) | The link moves to our own wrapper around sign-in |
| T7 | Changing one app's Better Auth secret signs that app's users out and nothing else | Written into the rotation table as found |
| T8 | The cookie cache at 5 minutes: a deleted session is refused when the cache has run out, and the "fresh session" call refuses at once | A shorter cache, or option (b) for the named actions only |
| T9 | The local PostgREST with an ES256 key set of two keys refuses the forgeries of step 4.1 | Stop: the local stack could not stand in for Neon |
| T10 | Whether Neon can be told to check an audience or issuer claim per project | Nothing: separate keys per environment (K1) already keep staging's tokens out of live |

#### Results (10 and 11 Dec 2026)

Run by the build chat "MW Neon 4.0 Trials" on the branch `platform/neon-4-0-trials` (trial code and every raw result under `packages/db/trials/`, kept at the git tag `neon-4-0-trials`, not merged). Neon: a throwaway Free project in Singapore (`aws-ap-southeast-1`), Postgres 17.12, the app database `mango_trials` made from `template0` with ICU `en-US` and **`lc_collate` and `lc_ctype` `en_US.UTF-8`, which Neon accepted**; the Data API switched on while the database was empty, Neon Auth and the public-schema grant both off, the same owner role (`neondb_owner`) for every run. Local: PostgREST 16.7 and Postgres in the compose stack `mw-neon-trials` (ports 56532 to 56535); Better Auth 1.7.28. Keys: three ES256 pairs made for the trials (A and B served, C a stranger or a later key). Calls were made from Thailand unless named.

| # | Answer | Date | Numbers |
| --- | --- | --- | --- |
| T1 | **Yes** | 10 and 11 Dec | With A and B served, B was accepted 1 s after the deploy; every role from both keys ran as that role, with the right `sub` (5 calls each). All 15 forgeries run on Neon refused, and the 3 HS256 cases and the no-`role` case run on 11 Dec (below) |
| T2 | **Answered; changed K7 and K9's steps** (Mark, 11 Dec 2026) | 10 and 11 Dec | Below |
| T3 | **Yes** | 11 Dec | 4,000 of 4,000 answered 200: 40 calls of a Netlify function in `us-east-2`, 100 tokens each, each signed just before its call, living 60 s, with no `nbf`. The database's clock minus the function's: −7 ms to +500 ms, median +2 ms. Round trip median 205 ms, 95th percentile 208 ms, longest 1,215 ms. 60 s stays (K5) |
| T4 | **Yes** | 10 and 11 Dec | Two Better Auth instances on one set of tables (schema `better_auth`): 100 sign-ups at once across both made 100 users and 100 accounts. The same email in both at once, 30 times: one user each time; the other got 422 `FAILED_TO_CREATE_USER` (the unique index on `email`, 23505). Signing in through the other app gave the same user id. **Google half (11 Dec)**, two instances (platform on port 56611, Moto Mangos on 56612) on one set of tables in a throwaway Neon database (`ba_trials`), Mark signing in with one Google test account in each: the same `userId` on both apps (`7579f090-d377-45d0-9ccf-a5a30d15980b`), `usersWithThisEmail` 1, `usersTotal` 1, `accountsTotal` 1, `emailVerified` true |
| T5 | **Yes** (with the limit below) | 10 and 11 Dec | `bot_prompt` reaches LINE's authorize address (`access.line.me`) through `additionalParams`, for a browser sign-in and a server call alike; a reserved parameter (`redirect_uri`) there is refused 400 `VALIDATION_ERROR`. Better Auth's default LINE scope is `openid profile email` (the spike used `openid profile`). **A LINE user with no email (11 Dec):** Better Auth's LINE provider refuses one by default (`/api/auth/error?error=email_not_found`). The trial channel has no email permission, and LINE's consent screen listed only "Main profile info" and "Your internal identifier". In the trial apps the provider's `mapProfileToUser` option gives such a user a placeholder email built from LINE's `sub`, ending in `.invalid` and never shown, and the sign-in completes; `prompt=consent` in `additionalParams` (not reserved by Better Auth) makes LINE show its consent screen every time, since a LINE account that has authorised the channel once otherwise skips it. **So §8b.9 step 4.5 makes the no-email case work deliberately** (the placeholder in Better Auth's table, null in ours), with a test, and step 4.5's Fable review checks it. **The consent screen (11 Dec)**, Mark's LINE account, `prompt=consent` on every link, the Official Account "Mango Neon Trials" (@686uutfx) linked to the Login channel (before the link, no friend option showed): with **`aggressive`** (port 56612) the consent screen had no friend option; after Allow, LINE showed a separate add-friend screen (`/oauth2/v2.1/beMyFriend`) for "Mango Neon Trials", its button "Already added" (disabled), and Back returned to the app. With **`normal`** (56611) the option was on the consent screen itself, a toggle "Added as friend", switched on, above the permissions; no second screen. With **no `bot_prompt`** (56611): no friend option anywhere. The sign-in completed each time through the `.invalid` placeholder: `userId` `57f015af-1e7f-4ae9-a0c5-97143f6ff939` on both apps, `emailPlaceholder` true, `emailVerified` false, accounts `["line"]`, `usersTotal` 2, `accountsTotal` 2: the LINE user is not joined to the Google user, as §8b.9 step 4.5 requires. **Limit:** this LINE account was already a friend of the Official Account (its creator), so the not-yet-friend state was not seen |
| T6 | **Yes** | 10 Dec | The session-create before-hook refuses: returning `false` answers 401 `FAILED_TO_CREATE_SESSION`; throwing Better Auth's `APIError` answers its status with our own code (403 `LINK_REFUSED` in the trial); a plain `Error` answers 500. In each case no session row and no cookie. A sign-up refused there leaves no user row either (one transaction). **At sign-up the new user's row is not visible from another connection** (not committed yet), but is through the hook's own context (`ctx.context.internalAdapter.findUserById`): the D3 link reads the user that way (§8b.9 step 4.3) |
| T7 | **Yes** | 10 Dec | After the platform's secret changed, its old cookie was refused (cached check and fresh); the Moto Mangos cookie was still accepted; both session rows stayed; signing in again gave the same user. A Moto Mangos cookie is refused by the platform |
| T8 | **Yes** | 10 Dec | Cookie cache at 300 s: after the session row was deleted, the fresh-session call (`disableCookieCache`) refused at once; the cached check was still served at 270 s and refused at 300 s (checked every 30 s) |
| T9 | **Yes** | 10 Dec | Local PostgREST 16.7 with the set {A, B}: both keys accepted for every role, with the right `sub`. All 17 forgeries refused (401 or 403), listed below |
| T10 | **No**; K1 covers it | 11 Dec | Neon's JWKS entry stores `jwt_audience` but does not enforce it: on a fresh address with the audience `mango-trials`, for 300 s, the right audience, a wrong one, none, a list with it and a list without it were all accepted (20 rounds). Neon's API has no issuer field. Neither stack checks `aud` or `iss`. Separate keys per environment (K1) keep staging's tokens out of live. **Platform and Moto Mangos share one key per environment, so neither `aud` nor the key tells the two brands apart: roles and grants do** |

**The 17 forgeries of T9** (local PostgREST, each refused):

1. no token;
2. a changed payload;
3. key C under kid A;
4. key C under its own kid;
5. key C with no kid;
6. `alg: none` with kid A;
7. `alg: none` with no kid;
8. HS256 with the key set's text as the secret;
9. HS256 with the public JWK's text;
10. HS256 with the public key's PEM;
11. HS256 with the x coordinate;
12. HS256 with the key set's text and no kid;
13. expired 5 minutes ago;
14. expired 60 s ago;
15. no `role` (401 `PGRST302`);
16. a role that does not exist (401 `22023`);
17. role `postgres` (403 `42501`).

Recorded locally, not judged (§8b.1): a token with no `kid` is checked against every key and accepted; a trusted key under the other key's `kid` is refused; about 30 s of slack on `exp`; a token with no `exp` is accepted; a future `nbf`, or an `iat` 5 minutes ahead, is refused.

**On Neon (T1)**, 15 run on 10 Dec, all refused: no token (401 `PGRST302`); a changed payload (401 `PGRST301`); C under kid A (401 `PGRST301`); C under its own kid (400 "jwk not found", no code); C with no kid (401 "missing key id"); `alg: none` with kid A, and with no kid (401); HS256 with the key set's text, with kid A and with no kid (401); expired 5 minutes and 60 s ago (401 `PGRST303`); a role that does not exist (400 `22023`); `postgres` (400 `22023`: no such role on Neon); and two new to Neon, `neondb_owner` and `authenticator` (403 `42501`). On 11 Dec the T9 cases left out were run: HS256 with the public JWK, the PEM and the x coordinate, each 401 `PGRST301` "signature algorithm not supported". **No `role` is not a refusal on Neon: the token runs as Neon's `anonymous` role, stopped only by grants** (200 with a grant to `anonymous`, 403 without; spike row 8). So all 17 cases have run on Neon. Also: key B under kid A refused (401); key B with no kid refused ("missing key id"; the local stack accepts it).

**T2, how Neon reads the key set** (what it changed: §8b.7):

- **Taking up a key:** a new key in the served set is accepted the first time a token names it (1 s).
- **Removing a key from the served set** at the same address: the removed key stayed accepted for the whole 3,596 s watched.
- **What reads the address again:** only a token whose `kid` the instance answering does not hold. No expiry by time: idle 10, 20, 30, 45, 60 and 120 s with the address down, held keys still accepted.
- **The address down (404):** held keys go on being accepted while only they are used (4 runs of 10 minutes with a call every 2 s; 54 of 54 over 5 minutes). One unknown-`kid` token makes Neon read the address; the read fails and **every key from that address is refused** (60 of 60, and 20 of 20 after 5 minutes idle), until a read succeeds. In two earlier runs with unknown-`kid` calls in the mix, a held key was refused 8 s and 36 s after the address went down.
- **Back up:** the first call accepted after 2 s; 20 in a row by 14 s; 0 to 6 s in 4 other cycles. Nothing needs to be done.
- **A redirect (301 and 302)** to a file holding a new key: the new key was never accepted (180 s), and the read counted as failed, so a held key was refused 10 of 10 until the plain file was served again (then 20 of 20).
- **Two addresses: yes.** A second JWKS entry was accepted (201), and keys served only from it were used (20 of 20). With the first address down: held keys 30 of 30; a burst of unknown-`kid` tokens, then 60 of 60; 120 s idle, 20 of 20; a refresh made while it was down, then 60 of 60. With the second down after a refresh: 60 of 60.
- **The refresh call:** `PATCH https://console.neon.tech/api/v2/projects/{project_id}/branches/{branch_id}/data-api/{database_name}` with the body `{}` (201 in 4.3 to 5.6 s). It does not reliably remove a key: in 2 early runs it dropped both keys at once; in 3 later clean runs (90 s and twice 10 minutes) it dropped nothing. The Console's own reload was not tried (it needs Mark's sign-in).
- **Other levers, from a clean start (10 minutes each, 2 rounds where named):** DDL in a throwaway schema, DDL in `public`, `notify pgrst`: nothing dropped (90 s, 10 of 10 each time). Deleting and re-adding the entry at the same address: nothing dropped (2 rounds). **A new address registered and the old entry deleted: the removed key refused for good after 34 s, the kept key never refused.** The Data API switched off and on: 37 s, the kept key never refused.
- **Errors:** a token naming a `kid` Neon does not hold is answered 400 "jwk not found" with no error code. **One 500 ("Internal service error") was seen on 10 Dec, in a 30-call series of unknown-`kid` calls;** it was not reproduced on 11 Dec in 300 unknown-`kid` calls and more than 4,300 held-`kid` calls. It is not retried (§8b.6): a 500 may come after a write has run. The retry covers 401 `PGRST301` and `PGRST303` for any method, and a 400 with no code for `GET` and `HEAD` only. That nothing runs before the refusal is proven for the two 401s and for "jwk not found" only, not for every 400 without a code.
- The CDN in front of the throwaway site served a new file at once after each deploy (checked from Thailand), so the cache is Neon's own. Neon's edge could not be checked.

**The throwaway things made for step 4.0** (Mark deletes them; the build chat never does) are listed in `docs/PROGRESS.md`, "Neon step 4.0: trials".

### 8b.11 Step 4.1 as built (11 Dec 2026)

Built on `platform/neon-4-1-signer` from `main` at `4eb5dc8`. No migration. Nothing calls the signer yet: stage 5's factories will. Every test listed in row 4.1 was committed and seen red before the change it pins.

**The two variables** (names and shapes; values only ever in each site's environment):

| Variable | Shape | Read by |
| --- | --- | --- |
| `MW_JWT_PRIVATE_KEY` | One line of JSON: a P-256 private JWK with its `kid` inside, `{"kty":"EC","crv":"P-256","x":…,"y":…,"d":…,"kid":…}`. The `kid` matches `^[a-z0-9][a-z0-9._-]{0,63}$` and names the environment and month (`live-2026-12`) | The signer (`@mango/db/signer`), and the build step's check |
| `MW_JWKS` | One line of JSON: `{"version":V,"keys":[JWK,…]}`, or during a rotation `{"version":V,"keys":[…],"previous":{"version":W,"keys":[…]}}`. Each JWK holds only `kty` `EC`, `crv` `P-256`, `x`, `y`, `kid`, and optionally `alg` `ES256` and `use` `sig`; a version matches `^[a-z0-9][a-z0-9-]{0,63}$` | The build step only (each app's `prebuild`) |

Both are read in `packages/db/src/signer/keys.ts` and nowhere else; ESLint's `mango/signer-only` refuses the names anywhere outside `packages/db/src/signer` (packages/db's own tests may name them, to test with keys they make). Neither has a `NEXT_PUBLIC_` name. `packages/db/jwks/new-key-pair.mts <kid>` prints a new pair, the private JWK for `MW_JWT_PRIVATE_KEY` and the public JWK for `MW_JWKS`, and writes nothing.

**The previous version lives in the same variable** (`MW_JWKS.previous`), not in a second variable and not kept by the build. Why: a rotation step is then one value changed per site, so the current and previous sets always change together and are checked together in one parse. The build refuses a previous version named like the current one, and one `kid` with two different keys across the two sets; the private-key check looks in both. A second variable could be left behind on one site, or be forgotten when the current set changes. "The build keeps it" would need state from the last deploy, which a Netlify build does not have. The old file is removed by a later deploy that drops `previous` (§8b.7, routine step 4.7, emergency step 8).

**What the build step does** (`packages/db/jwks/write.mts`, run as each app's `prebuild`): empties `public/.well-known/jwks/` (git-ignored), then writes `<version>.json` for the current set and, if named, the previous set: `{"keys":[…]}` with exactly that set's keys, each normalized to `kty`, `crv`, `x`, `y`, `kid`, `alg`, `use`. It logs one line, with the files and their kids and no key material. **It refuses the build when:** `MW_JWKS` is set but does not parse (an empty value counts as set); or `MW_JWT_PRIVATE_KEY` is set but does not parse; or its public half is not, under the same `kid`, in a file this build serves (current or previous). A refusal names only the variable and the place (`MW_JWKS.keys[1] has a private part`), never a value. **`MW_JWKS` absent entirely, with no private key** (Mark, 11 Dec 2026, while neither site has the variables and the Neon switch is off): the build passes, writes no key file and logs one warning line. Row 4.7 makes an absent variable refuse the build once the switch is on for that site.

**The signer** (`packages/db/src/signer/core.ts`; `@mango/db/signer` is the server-only entry, `index.ts`): four functions, the roles and lifetimes of §8b.1. The kept `anon` token is handed out only before its re-sign time (`exp − 60`), and only while its `exp` is no further ahead than 600 s. Every token's `exp` is checked against the clock once more before it leaves. **The user functions take a checked session** (`src/auth/checked.ts`): `getSessionUser()` returns a frozen object marked in a module-private `WeakSet`, so a copy, a JSON round trip or an object with the same fields is refused at run time. The type's brand alone cannot refuse a spread copy, which the run-time mark does. `checkedSession()` is not in the package's exports. The signer also refuses a user id that is not a uuid.

**Redirects: what could redirect the key file's path, and what was done** (T2: a redirect is an outage on Neon):

- **Next.js:** `trailingSlash` is unset (false), so the exact path is served as it is (a request with a trailing slash would be redirected, so Neon is given the exact address). The platform's two `redirects()` (old price-list links) cannot match it. Next-intl's plugin does not touch `public/` files.
- **`proxy.ts`:** both apps' matcher skips any path with an extension, so neither proxy runs for the file. Both now also pass `/.well-known/jwks` straight through before anything else (the platform's `publicPaths` gains it; the marketplace gets a `publicPaths` of its own), so a later matcher change cannot redirect it. **Found while testing:** without that, a marketplace matcher change would have rewritten the path to `/en/.well-known/…` (the red test showed it), and the platform's would have sent a signed-out reader to `/login` (307).
- **Netlify:** neither `netlify.toml` has `[[redirects]]`, and neither app has a `_redirects` file. Netlify's docs say a same-site redirect is a fallback that a real file overrides, unless the rule is forced. They say "Pretty URLs" is on by default and forwards `/about` to `/about/`, but they do not say it applies to a `.json` file. Netlify's password or team-login protection would answer the read with a prompt; it must be off for the production deploys Neon reads (spike point 16). A redirect to the primary domain (from `netlify.app`, or `www`) means Neon is given the address the site answers on directly (§8b.7).
- **Checked here:** both apps built with a two-version key set and served with `next start`: each file answers 200 with no redirect, holding exactly its set, and another version answers 404 (`packages/db/jwks/served.build.test.mts`, a CI job of its own). **Not checkable without a deploy:** Netlify's own layer. `packages/db/jwks/check-addresses.mts <address> <address>` is the runbook's read-only check of the two registered addresses. It prints each one's status, whether it redirects (redirects are never followed), whether any key has a private part, and the kids, then whether both files hold the same keys. It prints no key material and exits 1 on anything wrong.

**Netlify's ignore scripts and a rotation deploy** (docs read 11 Dec 2026; for row 4.7's runbook):

- **Changing an environment variable starts no build.** Netlify's triggers are a push, a build hook, a POST to the builds API, or a deploy started in the UI.
- **A build hook's build is never cancelled by the ignore command**, whatever it exits with (documented). The scripts now say so too: they build whenever `INCOMING_HOOK_URL`, `_TITLE` or `_BODY` is set.
- **"Clear cache and deploy site"** runs with `CACHED_COMMIT_REF` equal to `COMMIT_REF` (documented: "When a build runs without cache"), and the scripts already build on that, so it is never skipped.
- **A plain "Deploy site" is not safe.** Whether it runs the ignore command is not documented, and `CACHED_COMMIT_REF` is "the last commit that we built". If commits after the last build changed nothing either app is built from, the script compares two commits with no change and skips. A skipped build leaves the previous deploy live (inference: the docs say only that it is cancelled).
- **So every deploy of a rotation is started with the site's build hook or "Clear cache and deploy site"**, and then read back with `check-addresses.mts`: a skipped deploy shows the old kids.
- `apps/*/tests/netlify-ignore.test.ts` pins this: a docs-only push is skipped; an app change, a first build, a same-commit redeploy and a build-hook build are built.

**The local stack and CI** now check ES256, as Neon does. `packages/db/stack/make-keys.mts` makes a set of two P-256 keys at each start into `packages/db/stack/.env` (git-ignored; Compose reads it as its project `.env`), and prints the kids only. `compose.yaml` hands it to PostgREST (`PGRST_JWT_SECRET` from `MW_STACK_JWKS`, no default), and `npm run stack:up -w @mango/db` makes the keys and starts the stack. CI's three stack jobs make the keys in the run before starting the stack; `MW_STACK_JWT_SECRET` and its committed default are gone. No key is committed and none is a GitHub secret.

- `testing/stack.mts` signs every token through the signer around key A, so the apps' database suites use 60 s and 600 s tokens.
- Its proxy (`/rest/v1`) signs each request's token afresh when the stack's set verifies it, with the same role and `sub`. This stands in for stage 5's per-request signing, so a client made at the start of a long file never sends a token that has run out. Anything it cannot verify goes up unchanged, for PostgREST to refuse.
- A `platform_server` token with no `sub` (a refusal trial) comes from the any-claims helper (`testing/forge.mts`, its own stranger key; ESLint keeps every app and other package from importing it).
- `stack/forgeries.stack.test.mts` runs T9's 17 forgeries and pins the local stack's edges.
- `stack/roles.stack.test.mts` checks each role and `sub` from both keys, through a function it makes for its own run and drops at the end.

## 9. Sources

**The spike (23 to 24 Nov 2026):** [`neon-spike.md`](neon-spike.md); code and raw results at the git tag `archive/neon-spike-2026-11`, under `spike/neon/`. The spike found two Neon behaviours that Neon does not document: the Data API sets `request.jwt.claims`, and it does not apply a role's settings.

**Read 7 Dec 2026, for the §8a refresh** (each cited where it is used): Neon https://neon.com/docs/reference/api/dataapi/update-project-branch-data-api.md , https://neon.com/docs/data-api/get-started , https://neon.com/docs/data-api/access-control , https://neon.com/docs/data-api/custom-authentication-providers , https://neon.com/docs/reference/api/projects/add-project-jwks.md , https://neon.com/docs/introduction/plans , https://neon.com/pricing , https://neon.com/docs/extensions/pg-extensions , https://neon.com/docs/extensions/pg_cron , https://neon.com/docs/manage/roles , https://neon.com/docs/guides/schema-diff ; Better Auth https://www.better-auth.com/docs/concepts/database , https://www.better-auth.com/docs/adapters/postgresql , https://www.better-auth.com/docs/concepts/oauth , https://www.better-auth.com/docs/concepts/session-management , https://www.better-auth.com/docs/plugins/jwt , https://www.better-auth.com/docs/authentication/line , https://www.better-auth.com/docs/reference/options , https://www.better-auth.com/docs/guides/supabase-migration-guide (in part), https://www.better-auth.com/docs/concepts/cli ; Supabase CLI https://supabase.com/docs/reference/cli/supabase-db-push (in part), https://supabase.com/docs/reference/cli/supabase-gen-types , https://github.com/supabase/cli/releases ; PostgREST https://docs.postgrest.org/en/stable/references/auth.html , https://docs.postgrest.org/en/stable/references/configuration.html , https://docs.postgrest.org/en/stable/references/schema_cache.html , https://docs.postgrest.org/en/stable/references/transactions.html , https://docs.postgrest.org/en/stable/explanations/install.html , https://github.com/PostgREST/postgrest/releases/latest . Read through a tool that fetches pages; quotes in §8a come from page text where the tool returned it, and the two pages marked "in part" were read only partly. Not opened: https://neon.com/docs/legal/sla .

The rest were all read 19 Nov 2026. Most were read through a tool that summarises pages, so short quotes should be checked against the page before being relied on.

**Neon**

- Plans and prices: https://neon.com/docs/introduction/plans , https://neon.com/pricing . Free storage is given as 1 GB on some pages and 0.5 GB on others.
- Restore window: https://neon.com/docs/postgres/backup-restore/history-window
- Organisations and project transfer: https://neon.com/docs/manage/organizations , https://neon.com/docs/manage/orgs-project-transfer . That a Free and a paid organisation can sit side by side is implied, not stated.
- Neon Auth: https://neon.com/docs/auth/overview , https://neon.com/docs/auth/roadmap , https://neon.com/docs/auth/guides/setup-oauth , https://neon.com/faqs/managed-better-auth-vs-self-hosting-better-auth , https://neon.com/docs/auth/migrate/from-supabase , https://neon.com/blog/neon-auth-branchable-identity-in-your-database
- Data API: https://neon.com/docs/data-api/overview , https://neon.com/docs/data-api/custom-authentication-providers , https://neon.com/docs/data-api/access-control , https://neon.com/docs/changelog/2026-09-18 (status; seen as a search result only)
- RLS and the trusted-server pattern: https://neon.com/docs/guides/row-level-security , https://neon.com/docs/guides/rls-query-execution , https://neon.com/docs/extensions/pg_session_jwt
- Extensions, PostGIS versions, pg_cron: https://neon.com/docs/extensions/pg-extensions , https://neon.com/docs/extensions/pg_cron
- Roles: https://neon.com/docs/manage/roles
- Pooler and driver: https://neon.com/docs/connect/connection-pooling , https://neon.com/docs/serverless/serverless-driver , https://neon.com/docs/introduction/scale-to-zero
- Regions, uptime promise, status: https://neon.com/docs/introduction/regions , https://neon.com/sla , https://neonstatus.com (not opened)
- Moving in from Supabase: https://neon.com/docs/import/migrate-from-supabase , https://neon.com/docs/guides/logical-replication-supabase-to-neon , https://neon.com/docs/import/import-data-assistant
- Local and CI: https://neon.com/docs/local/neon-local , https://neon.com/docs/guides/neon-github-integration

**Supabase**

- Prices, plans, compute: https://supabase.com/pricing , https://supabase.com/docs/guides/platform/compute-and-disk , https://supabase.com/docs/guides/platform/manage-your-usage/compute
- Organisations, the two-free-projects rule, transfer: https://supabase.com/docs/guides/platform/billing-on-supabase , https://supabase.com/docs/guides/platform/project-transfer
- Backups and recovery: https://supabase.com/docs/guides/platform/backups . Uptime promise: https://supabase.com/sla
- Auth: https://supabase.com/docs/guides/auth/auth-hooks , https://supabase.com/docs/guides/auth/social-login , https://supabase.com/docs/guides/auth/custom-oauth-providers , https://supabase.com/docs/guides/auth/signing-keys
- Storage: https://supabase.com/docs/guides/storage/pricing
- Cron: https://supabase.com/docs/guides/cron
- CLI: https://supabase.com/docs/reference/cli/supabase-db-push
- Leaving: https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore , https://supabase.com/docs/guides/database/postgres/setup-replication-external

**Replacements**

- Better Auth: https://www.better-auth.com/docs/authentication/line , https://www.better-auth.com/docs/adapters/postgresql , https://www.better-auth.com/docs/guides/supabase-migration-guide , https://better-auth.com/blog/better-auth-joins-vercel
- Clerk: https://clerk.com/pricing , https://clerk.com/docs/guides/configure/auth-strategies/social-connections/line
- Cloudflare R2: https://developers.cloudflare.com/r2/pricing/ , https://developers.cloudflare.com/r2/buckets/public-buckets/ , https://developers.cloudflare.com/r2/api/s3/presigned-urls/ , https://developers.cloudflare.com/r2/reference/data-location/
- Netlify function region (default `cmh`, Singapore `sin`, Pro and Enterprise only): https://docs.netlify.com/build/functions/optional-configuration/ , https://www.netlify.com/pricing/ (both seen as search results, not opened in full)
- Netlify: https://docs.netlify.com/build/functions/scheduled-functions/ , https://docs.netlify.com/build/functions/background-functions/ , https://www.netlify.com/pricing/
- QStash: https://upstash.com/pricing/qstash

**Not checked, and said so above:** either vendor's incident history; Neon's Object Storage and Functions products; the hosted Supabase project's dashboard settings (the send-email hook, the SMTP set-up); whether the Data API applies role settings; whether a SQL-made role can bypass RLS on Neon. The last two are what the spike in §7.1 was for; it answered them (no, and yes). PostgREST's own documentation (the fallback of §7.2) was not read.
