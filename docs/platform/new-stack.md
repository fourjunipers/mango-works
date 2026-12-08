# The new stack, locally

The database stack the platform moves to (`docs/platform/neon-move-plan.md`, PR 2d): plain Postgres 17 and PostgREST, the way Neon and its Data API run them, with no Supabase. Built in `packages/db/stack/`. Until the cutover everything else still runs on Supabase; PR 2e moves the test suites onto both stacks.

## What is in it

| Part | What |
| --- | --- |
| `Dockerfile` | `postgres:17` (pinned by digest) with PostGIS 3.5.2 and pg_cron 1.6 from the Debian packages. Neon has PostGIS 3.5.7; no package of it exists for Postgres 17, so 3.5.2 is the nearest. btree_gist, citext and pgcrypto come with Postgres |
| `local-roles.sh` | Local only: makes `authenticator` (the one login role; `statement_timeout = 8s`) and `authenticated`. On Neon those are Neon's roles, never made or altered by us |
| `bootstrap.sql` | The same file runs locally and on Neon: roles `anon`, `service_role` (`bypassrls`) and `platform_server` (no `bypassrls`), all `nologin`, each granted to `authenticator` `with inherit false, set true` (stated, so nothing depends on whether Neon's `authenticator` inherits); schema `extensions` with PostGIS and pgcrypto. It may run again; it refuses a role that exists with other attributes rather than changing it |
| `compose.yaml` | The image and PostgREST v16.7 (pinned by digest). Schemas `public` and `platform`. **No anon role:** a request with no token is refused (401, `PGRST302`). Locally there is no `anonymous` role either: Neon's is never used by our grants |

## Running it

From `packages/db/stack`, with Docker running. On a 16 GB machine run one stack at a time: stop the Supabase stack first.

```bash
docker compose up -d --build --wait     # build the image and start
docker compose stop                     # stop, keep the data
docker compose down                     # remove the containers, keep the volume
docker compose down -v                  # and the volume (a fresh database next time)
```

| Variable | Default | What |
| --- | --- | --- |
| `MW_STACK_PROJECT` | `mw-stack` | Compose project name (containers, volume) |
| `MW_STACK_DB_PORT` | `55532` | Postgres on `127.0.0.1` |
| `MW_STACK_REST_PORT` | `55533` | PostgREST on `127.0.0.1` |
| `MW_STACK_DB_PASSWORD` | `postgres` | The superuser's password |
| `MW_STACK_AUTHENTICATOR_PASSWORD` | `authenticator` | `authenticator`'s password |
| `MW_STACK_JWT_SECRET` | a local test value | PostgREST's HS256 secret; the tests sign their tokens with it |

On Windows pick ports outside the reserved ranges (`netsh interface ipv4 show excludedportrange protocol=tcp`). Every value here is for a throwaway local database; none is used anywhere else.

Load the schema into the stack's `postgres` database with the runner:

```bash
MIGRATE_LOCAL_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55532/postgres npm run migrate -- --target local
```

The first run loads the baseline, records the 91 migrations it supersedes and the target `local`, then applies anything newer.

## The tests

```bash
export MW_STACK_DB_URL=postgresql://postgres:postgres@127.0.0.1:55532/postgres
export MIGRATE_TEST_ADMIN_URL=$MW_STACK_DB_URL
npm run test:migrate -w @mango/db    # the runner's database tests
npm run test:stack -w @mango/db      # the stack's own tests
```

`MW_STACK_REST_URL` (default `http://127.0.0.1:55533`) and `MW_STACK_JWT_SECRET` must match the stack. The stack tests:

- `bootstrap.stack.test.mts`: every role's attributes, `authenticator`'s four memberships and nothing else, the timeout on `authenticator` only, the bootstrap refusing a changed role, the extensions and their versions.
- `baseline.stack.test.mts`: the runner loads the baseline, with only the migrations it supersedes, into a fresh database (91 recorded, a second run applies nothing), so a migration added later never turns it red; every function's `md5(prosrc)` and definition, the tables' columns, constraints, indexes, policies, triggers and RLS flags, the types, the reference rows, the grants (`anon`, `authenticated`, `service_role`, `platform_server`, `PUBLIC`), the default privileges and what a new table, sequence and function get equal the Supabase replay's snapshot (`packages/db/baseline/replay-snapshot.json`), apart from the allow-list.
- `postgrest.stack.test.mts`: through PostgREST, no token is refused; `anon`, a member, another shop's member, a user with no membership and `service_role` each read what they should.
- `types.stack.test.mts`: `supabase gen types` against the stack equals `packages/db/src/database.types.ts`, apart from the `graphql_public` schema (Supabase's GraphQL API, which the new stack does not have).

In CI all of this runs in the job "@mango/db: migration runner".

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
