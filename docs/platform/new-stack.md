# The new stack, locally

The database stack the platform moves to (`docs/platform/neon-move-plan.md`, PR 2d): plain Postgres 17 and PostgREST, the way Neon and its Data API run them, with no Supabase. Built in `packages/db/stack/`. Until the cutover everything else still runs on Supabase; PR 2e moves the test suites onto both stacks.

## What is in it

| Part | What |
| --- | --- |
| `Dockerfile` | `postgres:17-bookworm` (pinned by digest) with PostGIS 3.5.2 (from PGDG's archive for bookworm) and pg_cron 1.6 (PGDG). Neon has PostGIS 3.5.7; no package of it exists for Postgres 17, so 3.5.2 is the nearest. btree_gist, citext and pgcrypto come with Postgres. The database is made **ICU `en-US`**, `lc_collate` and `lc_ctype` `en_US.UTF-8` (`POSTGRES_INITDB_ARGS`), as staging, live and Neon's app database (open point 18, decided by Mark on 10 Dec 2026). **Held on bookworm on purpose**: its ICU (libicu 72, Unicode 15.0, collation version `153.120`) is Neon's. Any change of base image runs point 18's sweep against staging again before merge (`docs/platform/neon-move-plan.md`, "Point 18 decided") |
| `local-roles.sh` | Local only: makes `authenticator` (the one login role; `statement_timeout = 8s`) and `authenticated`. On Neon those are Neon's roles, never made or altered by us |
| `bootstrap.sql` | The same file runs locally and on Neon: roles `anon`, `service_role` (`bypassrls`) and `platform_server` (no `bypassrls`), all `nologin`, each granted to `authenticator` `with inherit false, set true` (stated, so nothing depends on whether Neon's `authenticator` inherits); **Better Auth's login role `better_auth_login`** (step 4.2: `login`, nothing else, granted to nobody, `search_path = better_auth`, no password in the file); schema `extensions` with PostGIS and pgcrypto. It may run again; it refuses a role that exists with other attributes rather than changing it |
| `better-auth-login.sh` | Local only, after the bootstrap: sets `better_auth_login`'s password from `BETTER_AUTH_LOGIN_PASSWORD` (compose: `MW_STACK_BETTER_AUTH_PASSWORD`), read by psql's `\getenv`, so it is in no file and on no command line |
| `compose.yaml` | The image and PostgREST v16.7 (pinned by digest). Schemas `public` and `platform`. **No anon role:** a request with no token is refused (401, `PGRST302`). Locally there is no `anonymous` role either: Neon's is never used by our grants. **PostgREST checks ES256 tokens against a key set of two keys** (`PGRST_JWT_SECRET` from `MW_STACK_JWKS`, no default), as Neon checks ours (Neon move step 4.1) |
| `make-keys.mts` | Makes the stack's key set new at each start (two P-256 pairs, A and B) into `stack/.env`, git-ignored, which Compose reads as its project `.env`. Prints the kids only. The tests sign with key A through the signer (`testing/stack.mts`); key B is the set's second key. Never staging's or live's key, and nothing is committed, not even a test default |

## Running it

From `packages/db/stack` (`stack:up` from anywhere), with Docker running. `stack:up` runs `node stack/make-keys.mts` and then `docker compose up -d --build --wait`; a plain `docker compose up` refuses to start until the key file exists. On a 16 GB machine run one stack at a time: stop the Supabase stack first.

```bash
npm run stack:up -w @mango/db           # make a new key set, build the image and start
docker compose stop                     # stop, keep the data
docker compose down                     # remove the containers, keep the volume
docker compose down -v                  # and the volume (a fresh database next time)
```

**A volume made before the ICU image (branch `platform/neon-icu-provider`, 10 Dec 2026) must be deleted once** (`docker compose down -v`, then `docker compose up -d --build --wait` and load the baseline again): the database's locale is fixed when the volume is first made, and older volumes are libc `C.UTF-8` (or, before PR 2e, `en_US.utf8`). `bootstrap.stack.test.mts` ("the locale") fails on such a volume. CI builds the image afresh on every run.

| Variable | Default | What |
| --- | --- | --- |
| `MW_STACK_PROJECT` | `mw-stack` | Compose project name (containers, volume) |
| `MW_STACK_DB_PORT` | `55532` | Postgres on `127.0.0.1` |
| `MW_STACK_REST_PORT` | `55533` | PostgREST on `127.0.0.1` |
| `MW_STACK_REST_ADMIN_PORT` | `55535` | PostgREST's admin server (`/ready`, `/schema_cache`) on `127.0.0.1`; the test setup waits on it (`MW_STACK_REST_ADMIN_URL`) |
| `MW_STACK_DB_PASSWORD` | `postgres` | The superuser's password |
| `MW_STACK_AUTHENTICATOR_PASSWORD` | `authenticator` | `authenticator`'s password |
| `MW_STACK_JWKS` | none: `stack/.env`, made by `make-keys.mts` | PostgREST's key set (ES256, two keys); the tests read the private halves from the same file (`MW_STACK_KEYS_FILE` to point them at another) |
| `MW_STACK_BETTER_AUTH_PASSWORD` | `better-auth-local` | `better_auth_login`'s password, set at the image's first start (a volume made before step 4.2 has no such role: `docker compose down -v` once) |

On Windows pick ports outside the reserved ranges (`netsh interface ipv4 show excludedportrange protocol=tcp`). Every value here is for a throwaway local database; none is used anywhere else.

Load the schema into the stack's `postgres` database with the runner:

```bash
MIGRATE_LOCAL_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55532/postgres npm run migrate -- --target local
```

The first run loads the baseline, records the 91 migrations it supersedes and the target `local`, then applies anything newer.

### Better Auth's login role on Neon (step 4.2)

The bootstrap makes `better_auth_login` with no password. On a Neon database the owner role sets it once, from an env file that is never committed, with psql reading it from the environment (Mark runs this; the build chats never make or change a role on a hosted project):

```bash
# BETTER_AUTH_LOGIN_PASSWORD and the owner's address in the environment, never on the command line
psql "$NEON_OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
\getenv pw BETTER_AUTH_LOGIN_PASSWORD
alter role better_auth_login password :'pw';
SQL
```

The bootstrap must have run on the database's branch before the runner reaches `20261221000200` (it refuses otherwise, naming the bootstrap). Its rights come from that Neon-only step: USAGE on `better_auth` and `platform_private`, select, insert, update and delete on the four tables, EXECUTE on the three functions; the step's end check refuses anything more.

### The scripts' direct connection on Neon (step 5.4)

`@mango/db/direct` runs a script's statements as `service_role` inside one transaction, connected as the database's owner: `runAs(pool, "service_role", callback)` (`packages/db/src/direct/`). The address is `MW_DIRECT_DATABASE_URL`, in an env file that is never committed, read in `src/direct/address.ts` alone. On Neon the owner made `service_role` and so holds it with ADMIN only, which allows no `set role`: the bootstrap's line `grant service_role to current_user with inherit false, set true;` (step 5.0 D1) gives it the switch, never inherited. Without it the entry is refused with `42501`. Locally the runner is the superuser and needs none.

The entry also sets the session's role and claims back inside the transaction, before the commit (`set_config('role', 'none', false)`, `set_config('request.jwt.claims', '', false)`), and reads them there: on Neon the address is pooled (PgBouncer, transaction mode), so a read after the commit may run on another server backend, and a session set left by a callback (a DO block) would reach the owner role's next clients (step 5.0 (4)). The read after the commit stays as a second check only. **The Neon check must also run one DO-block callback through the pooled address and check the next transactions' `current_user`** (`direct.neon.test.mts`, its third case: 20 pooled connections at once, none left as `authenticated` or with claims).

The check on Neon is by hand, on a throwaway project Mark makes (never staging or live, never in CI): `MW_DIRECT_DATABASE_URL` (the owner's pooled address of the app database, not `neondb`) and `MW_DIRECT_NEON_THROWAWAY=yes` in that file, then

```bash
node --env-file=<that file> node_modules/vitest/vitest.mjs run --config packages/db/stack/vitest.neon.config.mts direct.neon.test.mts
# or: npm run test:neon:direct -w @mango/db, with the two variables in the environment
```

## The tests

```bash
export MW_STACK_DB_URL=postgresql://postgres:postgres@127.0.0.1:55532/postgres
export MIGRATE_TEST_ADMIN_URL=$MW_STACK_DB_URL
npm run test:migrate -w @mango/db    # the runner's database tests
npm run test:stack -w @mango/db      # the stack's own tests
```

`MW_STACK_REST_URL` (default `http://127.0.0.1:55533`) must match the stack, and the key file (`stack/.env`, or `MW_STACK_KEYS_FILE`) must be the one the stack started with. The stack tests:

- `bootstrap.stack.test.mts`: every role's attributes, `authenticator`'s four memberships and nothing else, the runner's own `service_role` membership (D1: inherit false, set true, run twice), the timeout on `authenticator` only, the bootstrap refusing a changed role, the extensions and their versions.
- `baseline.stack.test.mts`: the runner loads the baseline, with only the migrations it supersedes, into a fresh database (91 recorded, a second run applies nothing), so a migration added later never turns it red; every function's `md5(prosrc)` and definition, the tables' columns, constraints, indexes, policies, triggers and RLS flags, the types, the reference rows, the grants (`anon`, `authenticated`, `service_role`, `platform_server`, `PUBLIC`), the default privileges and what a new table, sequence and function get equal the Supabase replay's snapshot (`packages/db/baseline/replay-snapshot.json`), apart from the allow-list.
- `direct.stack.test.mts`: `@mango/db/direct` as an owner made as Neon makes one (createrole, no superuser, ADMIN-only membership): refused with `42501` before the bootstrap's D1 grant; after it, `service_role` with the constant claims, `app_role()`, RLS passed, the pooled connection the owner's again after a commit and a rollback, session sets and other roles refused.
- `postgrest.stack.test.mts`: through PostgREST, no token is refused; `anon`, a member, another shop's member, a user with no membership and `service_role` each read what they should.
- `forgeries.stack.test.mts`: the 17 forgeries of trial T9 (neon-move-plan.md §8b.10), each refused by the local PostgREST, and the local stack's own edges pinned and named (a token with no `kid` accepted locally, refused on Neon; a future `iat` or `nbf` refused locally, accepted on Neon; no `exp` accepted on both).
- `roles.stack.test.mts`: each of the signer's four tokens runs as its role, the two with a user carry its `sub`, from either key of the set (through a function made for that file and dropped at its end).
- `types.stack.test.mts`: `supabase gen types` against the stack equals `packages/db/src/database.types.ts`, apart from the `graphql_public` schema (Supabase's GraphQL API, which the new stack does not have).

In CI all of this runs in the job "@mango/db: migration runner".

## The app suites on the new stack (PR 2e)

Every database test file of both apps runs on either stack. `MW_DB_STACK=new` picks the new stack; without it, Supabase as before.

```bash
# the stack up, the baseline and every migration loaded (above), then:
MW_DB_STACK=new MW_STACK_PROJECT=<project> npm run test:db -w @mango/platform
MW_DB_STACK=new MW_STACK_PROJECT=<project> npm run test:db -w @mango/marketplace
```

What changes on the new stack, all in test code (`packages/db/testing/`, exported as `@mango/db/testing`; the apps' `tests/db/helpers.ts`, `global-setup.ts` and `vitest.db.config.mts`). No app code changes.

- **The global setup** checks that the baseline is loaded and that the runner applied the Neon-only step (`migration_history.applied` holds `20261220000100` from `neon-only`; otherwise it stops and says to run `npm run migrate -- --target local`), runs the test-setup file (and the seed), then **waits until PostgREST has loaded its schema cache with the schema as it is** (`waitForRestReady()` in `testing/stack.mts`, at most 60 s; unit tests in `testing/rest-ready.test.mts`): PostgREST's admin server (`/ready` and `/schema_cache`, port 55535 on loopback, `MW_STACK_REST_ADMIN_URL`) must answer ready and its cache must hold exactly the relations (with their columns) and routines the catalog has. It sends no `NOTIFY` of its own: nothing it changes is in the cache; the runner's `NOTIFY` after the last migration is the one that matters. Why (PR 2e, CI run 48086216348): on a fresh volume PostgREST starts before the baseline, its first load fails (`schema "platform" does not exist`) and it waits out a reconnect back-off (1, 2, 4, 8 s) before it acts on the reload, answering 503 `PGRST002` meanwhile. The marketplace's also loads `supabase/seed.sql` once, with `auth.users` and `auth.identities` read as the stand-in's tables.
  - `test-setup/users-stand-in.sql` adds schema `test_auth` with `users` and `identities` and the four feeder triggers on them, calling the same functions as on Supabase (`handle_new_user()`, `handle_user_email_change()`, `platform_private.handle_auth_user_deleted()`, `handle_line_identity()`). So a user made, renamed or deleted in a test runs the same database rules as on Supabase.
  - Point 7's grants are no longer a test-setup file: since PR 2f they are the Neon-only step `supabase/neon-only/20261220000100_platform_server_grants.sql`, which the runner applies on the local new stack and on Neon (never on Supabase). It grants `platform_server` USAGE on `platform` and EXECUTE on the 14 price-writing functions, revokes EXECUTE on them from `authenticated`, and ends with a check that refuses any other right, a column right included.
- **A small proxy** (`127.0.0.1:25534`, `MW_STACK_PROXY_PORT`; below Linux's range for outgoing connections, 32768-60999) passes `/rest/v1/*` to PostgREST, so supabase-js works unchanged. Anything else (GoTrue, Storage) answers 404 with code `MW_NEW_STACK`.
- **Tokens are made by the signer** (`packages/db/src/signer`) around the stack's key A: the anon and service tokens, each member's token and the `platform_server` token, with the signer's lifetimes (60 s; anon 10 minutes). **The proxy signs each request's token afresh** with the same role and `sub` when the stack's key set verifies it, as stage 5's factories will sign per request, so a client made at the start of a long file never sends a token that has run out; a token it cannot verify (a forgery) goes up unchanged. Only loopback addresses are accepted, on both stacks.
- **Test users (Neon step 4.6).** `createUser()` (and so `createTenant()`'s members) makes a real Better Auth user through our own instance (`@mango/db/testing/sign-in-users`: the configuration in `src/auth/better-auth/instance.ts`, connected as `better_auth_login`): an email-link sign-up, followed, so the session insert's trigger links the user to `platform.users` and the profile as in production. Cleanup (`deleteUser()`, `deleteAccount()`) removes such a user with our wipe and then our row (a user with history keeps the wiped, disabled row). **The stand-in stays for two kinds of test only**, asked for by name with `createUser(label, { via: "feeder" })` (or `createTenant(label, shop, { via: "feeder" })`): the tests of Supabase's four feeder triggers (a delete in `auth.users`, an email change, a new identity: `users-table`, `disabled-user-guard`, three tests in `security-audit`), which run on Supabase until the cutover and have no Better Auth equivalent; and the tests that write a user's Better Auth rows themselves and count them (`better-auth`, `better-auth-role-sync`), which need a user with none, as the cutover's copy leaves one. `deleteAccount()` and `changeAccountEmail()` on such a user work on the stand-in's rows, whose triggers run the feeders. On Supabase both kinds are GoTrue users, as before. The marketplace's `tests/db/helpers.ts` still makes its users in the stand-in, and the marketplace's suite loads `supabase/seed.sql` through it.
- **The demo seed on the new stack**: `npm run seed:new-stack -w @mango/platform` (with `MW_STACK_*` set and `DEMO_PASSWORD`, with `DEMO_ADMIN_PASSWORD` for a platform admin, in an env file never committed) runs `scripts/seed.mts` unchanged through `tests/new-stack/seed.mts`, which passes it Better Auth's side: each demo user is given an account with `DEMO_PASSWORD` (`testing/password-user.ts`: no route makes one) and signs in through our instance, and a member acts with the signer's token after a password sign-in. On Supabase `npm run seed` is as before.
- **The 14 price-writing functions.** A call to one of them through the API is sent with a `platform_server` token carrying the member's `sub` (`priceWriterFetch()`). SQL a test writes by hand goes through `asStackCaller()` (`testing/sql-caller.mts`). On the new stack it runs only the statement that calls one of the 14 as a member as `platform_server`, with the member's claims; the role and claims go back straight after it. A member's call outside a transaction, with the claims set for the session (`set_config(..., false)`, as the race files do), runs in a transaction of its own with the role and claims set local to it. It refuses a script it can't read with certainty. On Supabase both send everything as written.
- **Only test code imports `@mango/db/testing`.** The booking boundary test (`packages/booking/src/book-online.test.ts`) skips the folder in its walk for paths round `bookOnline()` (the harness names `create_order` among the 14 and signs the tests' `service_role` token), and fails if anything but test code imports it.
- **Grant pins:** `PRICE_WRITER_MEMBER` in the platform's `tests/db/helpers.ts` is `authenticated`'s EXECUTE on the 14: "true" on Supabase, "false" on the new stack. It is the one grant that differs.
- **The skip list** (`tests/db/stack-skips.ts` in each app) is closed. It names the tests that need what the new stack does not have (pg_cron, the `auth` schema, Storage), each with its reason. A stale entry fails twice: in the unit test `tests/stack-skips.test.ts`, and when the file runs on the new stack.

In CI: "@mango/platform: database tests (new stack)" and "@mango/marketplace: database tests (new stack)", beside the Supabase jobs. Playwright stays on Supabase. Since 13 Dec 2026 the platform's suite runs in 17 shards by file (`vitest --shard`; 17 since the third join, 14 from 25 Dec 2026, 10 before; 8 from 19 Dec 2026 before the split of `charge-rules-callers`, 7 from 18 Dec 2026, 6 from 17 Dec 2026, 5 from 15 Dec 2026, 4 before), each with its own stack: "@mango/platform: database tests (new stack) [1/17]" to "[17/17]". The check named "@mango/platform: database tests (new stack)" is now a summary job that passes only if all of them succeeded, and prints their counts summed (`.github/scripts/ci-shards.mjs`). Supabase's "@mango/platform: RLS + Playwright" is sharded the same way (7 RLS shards since 19 Dec 2026, 6 the same day before the split, 5 from 18 Dec 2026, 4 from 15 Dec 2026, 2 Playwright shards, one summary).

## Built apps against the new stack (Neon step 5.2)

Each app's real `npm run build` (its prebuild included) and `next start`, with the switch on (`NEXT_PUBLIC_MW_SIGN_IN=better-auth`, which moves sign-in and the data path together), against the local stack: sign-in through Better Auth's tables, data through PostgREST. The set-up is `packages/db/testing/built-app.mts` (exported as `@mango/db/testing/built-app`); test code only.

- **Every value comes from the stack:** the switch, `MW_DATA_API_URL` and the stack's key A as the site's signing key (`dataPathEnv()`), the stack's public set as `MW_JWKS` (`servedKeySetEnv()`; the prebuild refuses a key without it), `better_auth_login` on the stack as `MW_BETTER_AUTH_DATABASE_URL`, a new random `MW_BETTER_AUTH_SECRET` per bring-up, `MW_SIGN_IN_EMAIL=capture`, `MW_SITE_URL` the served origin. `NEXT_PUBLIC_SUPABASE_URL` points at a closed loopback port (only the photo addresses still read it with the switch on, until stage 6). Variables a developer's own `apps/<app>/.env.local` could hold (keys, Resend, Google and LINE, Stripe, staging) are set empty, so Next's env loading cannot bring them in: both providers are absent and the instance offers email only. Sentry is off too, unless a test names its own collector on 127.0.0.1 (`sentryDsn`, or `--sentry-dsn=` on the command line; any other host is refused).
- **The data path** reaches PostgREST through `startPassThroughProxy()`: `/rest/v1` on `MW_STACK_PROXY_PORT`, every request sent on unchanged (the app's own token, never signed afresh as the database suites' proxy does). It runs in the caller's process, so builds are never synchronous: Moto Mangos prerenders with data through it.
- **Served on `http://localhost:<port>`**, loopback only. Not `--hostname 127.0.0.1`: with an address there, Next 16.4.5's `next start` sends Moto Mangos' language rewrite (`/` to `/en`) through the proxy again, which answers `/en` with its 308 to `/`, so every English page loops (with the switch off too).
- **Captured mail:** the capturing transport keeps mail in the server's own memory. `testing/built-app-mail.mjs`, loaded into `next start` only (`NODE_OPTIONS=--import`), relays each kept email to a file (`MW_BUILT_APP_MAIL_FILE`); `RunningApp.readMail()` reads it. Nothing is sent or printed.

The tests (`packages/db/built/`):

```bash
# the stack up, the baseline and every migration loaded (above), MW_STACK_* set, then:
npm run test:built-apps -w @mango/db
```

- `platform.built.test.mts`: a user signs up through the built app (no session before verifying), verifies through the mail the app kept, signs in with the password, and loads the start page, which reads through `platform-server` with `userToken()`: it lists the user's two shops and nothing of a third shop with a member of its own; that shop's pages are a 404 for the user, their own are served. Signed out, the start page and a shop page send the visitor to `/login` and show no shop data: **the platform has no signed-out page that reads data**.
- `marketplace.built.test.mts`: signed out, a shop page made after the app started is read on the request with the anon token (a live shop shown; a draft shop, which RLS keeps from anon, not); the home page lists the stations (the baseline's reference rows) from `station_list()`.

`MW_BUILT_PLATFORM_PORT` and `MW_BUILT_MARKETPLACE_PORT` pick the ports (default: free ones); `MW_BUILT_SKIP_BUILD=1` serves the last build. In CI: the job "@mango/db: both apps built against the new stack".

**Bringing an app up and keeping it up (step 4.7's Playwright starts here):**

```bash
node packages/db/testing/built-app-up.mts platform=3200 marketplace=3000   # add --no-build to serve the last build
```

It serves the pass-through proxy, builds each app in turn, serves it with `next start`, prints each origin (`http://localhost:<port>`) and passes each server's output to stderr, and stops everything on Ctrl+C or a signal. With `MW_BUILT_APP_MAIL_DIR` set, each app's captured mail goes to `<dir>/<app>.jsonl`, one JSON object per line (`to`, `subject`, `url`, …): a Playwright test reads the link from there. For 4.7: point Playwright's `webServer.command` at this script with the stack's `MW_STACK_*` in its `env`, `webServer.url` at `http://localhost:<port>/login`, and give it a timeout long enough for a production build (about 1.5 minutes per app locally); or call `bringUpApp()` from a global setup. A Moto Mangos sign-in reads its mail the same way.

## The baseline

`supabase/baseline/` holds the schema the 91 migrations built, as one load: `schema.sql`, `reference-rows.sql` and `baseline.json` (the files, and every superseded migration's version, name and checksum). The runner loads it into an empty database only (`docs/platform/migration-runner.md`). **It is never edited by hand**, and never changed once loaded: a schema change is a new migration.

It is made by a script, from a fresh local Supabase replay of every migration:

```bash
npm run baseline:make -w @mango/db -- --project-id <id> --port-base <port>
```

The script starts a Supabase stack of its own (in a temporary folder, ports `<port>` to `<port>+63`), runs `supabase db reset` with no seed, checks that exactly the checkout's migrations were applied, dumps `public`, `platform` and `platform_private` with `pg_dump --schema-only --no-owner`, leaves out the allow-list, refuses anything that names `auth.`, `storage.`, `cron.`, `vault.`, a Supabase role or the `postgres` role (apart from two named exceptions), and writes the files with LF only. Two runs give the same bytes. It also writes `packages/db/baseline/replay-snapshot.json`, the catalog the stack tests compare against. It stops the replay at the end (the volume stays). `--reuse` dumps a replay that is already running; `--keep-running` leaves it up.

**What is left out, and why:** `packages/db/baseline/allow-list.mts` (each entry with its reason). In short: the four feeder triggers on `auth.users` and `auth.identities` (their functions stay), the storage policies and buckets, the six default privileges in `public` (postgres's and `supabase_admin`'s), the grant to `postgres`, `CREATE SCHEMA public`, pg_cron and its schedules (`schedule_order_jobs()` stays), and Supabase's own extensions. The disabled-user guard and its five triggers, and `platform.users`, are in.

**Default privileges.** `schema.sql` ends with `service_role`'s three in `platform` (20261110000100), written without `for role postgres`: they bind to the role that loads the baseline (postgres locally, the owner role on Neon), so **every later run on that database must use the same role**. Then a new table, sequence or function in `platform` is usable by `service_role`, and a new table or sequence in `public` or `platform` is closed to `anon` and `authenticated`, as on Supabase. A new function is still executable by PUBLIC in both schemas (Postgres' own default, on both stacks), so every function revokes it by name.

**Three CHECK constraints print differently** once the dump is read back (`PRINTED_DIFFERENTLY` in the same file): a `BETWEEN` inside an `AND` is stored as a nested `AND`, which Postgres flattens when it parses the dump. The rule is the same.

### The reference rows

Rows that migrations write at the top level (outside any function body) and that a fresh database still holds after the replay. `reference-rows.sql` is dumped with `--inserts`, rows in a fixed order, without the columns a volatile default fills (ids from `gen_random_uuid()`, `now()` timestamps): those are made again at load, so two runs give the same file. **For stage 8's data copy this means the stations' ids and these timestamps on the new stack are not live's.**

| Table | Rows | Written by | Columns made again at load |
| --- | --- | --- | --- |
| `public.stations` | 182 | `20261107000100` | `id`, `created_at`, `updated_at` |
| `public.ranking_settings` | 1 | `20261107000200` (`default values`) | `updated_at` |
| `public.vehicle_types` | 5 | `20261110000400`, `20261111000300` | `created_at` |

Every other top-level write in the migrations, and why it leaves no row in a fresh database:

| Migration | Write | Why no row |
| --- | --- | --- |
| `20261104000200` | `insert into public.bike_catalog … select … from public.bike_models` | Copies existing rows; none in a fresh database |
| `20261104000600` | `insert into storage.buckets` | Storage: allow-listed, outside the dumped schemas |
| `20261105000100` | `insert into public.bike_model_downtime … select … from public.bike_models` | Copies existing rows |
| `20261110000300` | `insert into platform.locations … select … from platform.tenants` | Copies existing rows |
| `20261114000200` | `insert into platform.product_listings … select … from platform.products` | Copies existing rows |
| `20261115000100` | `insert into platform.product_pricing`, `platform.pricing_settings` (`… select … from platform.products`) | Copies existing rows |
| `20261124000100` | `insert into platform.order_counters … select … from platform.tenants` | Copies existing rows |
| `20261217000100` | `insert into platform.users … select … from auth.users` | Copies existing users |
| 22 updates (`20261104000200` to `20261214000100`) | `update` of existing rows (backfills) | Change rows only where there are some |

`make.mts` checks on every run that each table holding rows after the replay is named by a top-level `insert` in some migration, and stops otherwise; every such table goes into `reference-rows.sql`. `baseline/baseline.test.mts` checks the committed file against the same scan.
