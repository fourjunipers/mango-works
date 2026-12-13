# The migration runner (new stack)

Our own runner for the local new stack and Neon (`docs/platform/neon-move-plan.md` §8a point 1, built in PR 2c; Fable's A to G from the review of PR 158 added in PR 2d). **Supabase keeps `supabase db push`**: the runner refuses every Supabase host, staging and live included. Code: `packages/db/migrate/`; its tests: `packages/db/migrate/*.test.mts`.

## Running it

From the repository root. A target is always named; there is no default.

```bash
npm run migrate -- --target local --dry-run   # list what would apply; change nothing
npm run migrate -- --target local
npm run migrate -- --target staging
npm run migrate -- --target live              # only from a checkout on main
npm run migrate -- checksums                  # every migration's version, name, checksum
```

Settings come from the environment (for example `node --env-file=<file>`, never committed). Nothing the runner prints holds an address, a password or a key.

| Target | Variables |
| --- | --- |
| `local` | `MIGRATE_LOCAL_DATABASE_URL`: a loopback address (`localhost`, `127.x`, `::1`) |
| `staging`, `live` | `NEON_<TARGET>_DATABASE_URL` (the **direct** address, not `-pooler`), `NEON_<TARGET>_API_KEY`, `NEON_<TARGET>_PROJECT_ID`, `NEON_<TARGET>_BRANCH_ID` |

The address may carry only `sslmode` and `channel_binding`. Neon targets always use TLS with a verified certificate. Before a Neon run touches the database, the runner asks Neon's API whether the branch named holds the endpoint the address reaches, so the refresh goes to the branch that was migrated.

## What it reads

- `supabase/migrations/`: every migration, as today.
- `supabase/neon-only/`: migrations for the new stack only (the Supabase CLI never reads it). Both folders are **one sequence by timestamp**; a timestamp is used in one folder only.
- `supabase/baseline/`: `baseline.json` and the SQL files it names (made by `npm run baseline:make -w @mango/db`, see `docs/platform/new-stack.md`):

  ```json
  { "files": ["schema.sql", "reference-rows.sql"],
    "superseded": [{ "version": "20261024000100", "name": "…", "checksum": "<sha-256>" }] }
  ```

  `npm run migrate -- checksums` prints the list `superseded` is cut from. The files are plain SQL that `pg`'s `query()` runs: a psql line (`\restrict`, `\connect`, …) or `COPY … FROM stdin` is refused before anything runs (G), and so is an empty `superseded` list (C).

File names are `<14-digit timestamp>_<snake_case>.sql`; another `.sql` name is refused.

## What it guarantees (§8a point 1), and the test of each

| Guarantee | Tests |
| --- | --- |
| One runner at a time: a session advisory lock (key `7170407`) on the direct connection; a Neon `-pooler` address is refused. A second run waits (10 minutes at most), then finds nothing to do. Before each commit the run checks it still holds the lock | `runner.db.test.mts` › one runner at a time; `targets.test.mts` › the pooler |
| One transaction per file, its history row inside it. A file that fails leaves nothing, history row included; files before it stay | `runner.db.test.mts` › one transaction per file |
| A file with its own `begin`, `commit`, `end`, `rollback`, `abort`, `savepoint`, `release`, `start transaction` or `prepare transaction` at the top level is refused before anything runs; nothing inside a body, comment, string or quoted name trips it. `begin atomic` bodies are refused (write the body as a string) | `scan.test.mts` (every file in `supabase/migrations`, and both kinds of case); `runner.db.test.mts` |
| A fresh session per file | `runner.db.test.mts` › a fresh session per file |
| Checksums (sha-256) over the bytes as git stores them: `.gitattributes` stores text with LF, so CRLF becomes LF and nothing else changes. The runner also **applies** those bytes, so a CRLF checkout writes no CR into a function body. An applied file changed by one byte, renamed or missing is refused | `files.test.mts` › checksums; `runner.db.test.mts` › checksums |
| A file older than the newest applied one is refused (no out-of-order apply), whichever folder it is in | `runner.db.test.mts` › order |
| The refresh runs at the end of every run, even when nothing was applied: `NOTIFY pgrst, 'reload schema'` locally, Neon's `PATCH …/branches/{branch}/data-api/{database}` on Neon. The run fails if it fails | `runner.db.test.mts` › the refresh; `refresh.test.mts` (a fake Neon on loopback) |
| The baseline: on a database with no history, load it, write every superseded version with its checksum as applied (via `baseline`), then apply newer files. Refused if a superseded file differs from the list, or a file it should supersede is missing from it. A failing baseline leaves nothing. With no baseline, an empty database is refused | `runner.db.test.mts` › the baseline (a small fixture in `migrate/fixtures`); `files.test.mts` › the baseline; on the new stack, the repository's own baseline: `stack/baseline.stack.test.mts` |
| **C.** "Already loaded" is judged from `migration_history.baseline`, never from `applied` being empty: history emptied after a load does not load it again. Refused, naming both checksums: a baseline edited after it was loaded. Refused: a loaded database whose baseline is gone from the checkout; more than one baseline row; a database migrated from files (no baseline recorded) when the checkout has one; a baseline into a database that is not empty | `runner-2d.db.test.mts` › C |
| **B.** The database knows its target: one row in `migration_history.target` (`local`, `staging` or `live`), written in the baseline's transaction (or, with no baseline, the first file's). A run, dry runs included, whose `--target` differs is refused before anything is applied; so is history with no target row | `runner-2d.db.test.mts` › B |
| **D.** One transaction per file, checked: `pg_current_xact_id()` is read before the file and again after its history insert; if they differ, the run fails naming the file, and the file gets no history row | `runner-2d.db.test.mts` › D |
| **F1** (Fable, PR 166). Before a baseline loads, every default privilege is read (`pg_default_acl`, in any schema or none, as `<owner> in schema X on tables: SELECT to anon` or `<owner> in every schema …`). The load is refused, naming each, if one gives a right to any role other than its own owner and `neon_superuser` (PUBLIC included): a table the baseline creates would otherwise get rights no migration wrote. Read only before the load, never again | `runner-2e.db.test.mts` › F1 |
| **L1** (Fable, PR 166). The emptiness check also sees standalone enums and domains that no extension owns (`type public.mood`) | `runner-2e.db.test.mts` › L1 |
| **L2** (Fable, PR 166). A file that ends or replaces the runner's transaction (the D check) still gets the schema-cache refresh before the run fails, because what ran before its `COMMIT` is in the database. A file that fails inside its transaction gets none: nothing of it was kept | `runner-2e.db.test.mts` › L2 |
| **E.** A commit refused with a Postgres code (a deferred constraint) says "failed at commit, nothing kept: <code> …"; "the commit's answer was lost" is kept for an error without a code (the connection gone) | `runner-2d.db.test.mts` › E |
| **F.** `keepAlive: true` on every connection | `runner.test.mts` › F. keepAlive |
| Live is refused unless the checkout is on `main` with every migration committed, and (**A**) after `git fetch origin main`, `HEAD` equals `origin/main` | `targets.test.mts`, `cli.test.mts` |
| Neon-only files merged with `supabase/migrations` by timestamp | `files.test.mts`, `runner.db.test.mts` › order |
| History in a schema of its own, `migration_history` (`applied`, `baseline`, `target`), not exposed by the Data API and outside `public`, `platform` and `platform_private`; no access for any other role | `runner.db.test.mts` › the history table |
| Never Supabase: refused by host before connecting (exactly, or by suffix, `supabase.co`, `.com`, `.in`, `.net`, `.red`, `.io`, `.green`, and any host naming `supabase`), then by an allow-list (local: loopback; Neon: `ep-….neon.tech`), then after connecting by Supabase's roles | `targets.test.mts`, `cli.test.mts`, `runner.db.test.mts` › never a Supabase database |
| A dry run lists what would apply and changes nothing (no lock, no history schema, no refresh) | `runner.db.test.mts` › the dry run |

## When something goes wrong

- **A statement that cannot run in a transaction** (`create index concurrently`, `vacuum`, `alter system`, …): not supported. Postgres refuses it inside the file's transaction (`25001`) and nothing of the file is kept. Write the blocking form instead (`create index`); if one is ever truly needed, ask first: it would need a separate, non-transactional path.
- **The connection is lost in the middle of a file:** Postgres rolls the transaction back, history row included; the run fails, and the next run applies the file again. **If only the answer to `commit` is lost,** the run says so: the history row committed or did not with the file, so the next run either skips it or applies it.
- **The lock's session is lost:** the next file's check before commit fails and that file is rolled back; the run fails. (A second run could start in the moment between that check and the commit; the history table's key on `version` still lets one write only.)
- **The run is killed between a commit and the refresh,** or the refresh fails: what committed stays; the Data API may serve the old schema until a refresh. The run never reported success. **Run again**: every run ends with the refresh, even with nothing to apply. A run that fails after some files committed tries the refresh before it stops.

## Its own tests

Unit tests run with `npm test -w @mango/db`. The database tests run against the new stack's Postgres (`docs/platform/new-stack.md`); a plain Postgres 17 works too:

```bash
MIGRATE_TEST_ADMIN_URL=postgresql://postgres:<pw>@127.0.0.1:<port>/postgres npm run test:migrate -w @mango/db
```

On Windows pick a port outside the reserved ranges (`netsh interface ipv4 show excludedportrange protocol=tcp`). Each test makes a database of its own. In CI: the job "@mango/db: migration runner", which builds the new stack and runs these and the stack's own tests.

## Proved on a Neon branch (PR 2f, 9 Dec 2026)

On a Neon Free project made for the proof only (Postgres 17, Singapore), with the owner role `neondb_owner` and the target name `staging`:

- **The refresh is `PATCH …/branches/{b}/data-api/{db}` with the body `{}`**, answered 201. It took 4.3 to 4.8 s each time. The settings (`db_schemas`, `db_extra_search_path`, `db_max_rows`) go in the same call's `settings` and read back through `GET` on the same path (not in Neon's reference, but it answers).
- **Enabling the Data API refuses `db_schemas` that names a schema not yet made** (400, "schema does not exist"). So a new project is enabled with the defaults first, then the schemas are set by `PATCH` once the baseline has made them (stage 2's order).
- **A function added by a run answered through the Data API with no step by hand**: `20261220000200` and a throwaway probe migration, each followed by the runner's refresh, answered at once. Without the refresh the new function stayed 404 `PGRST202` for 90 s: Neon does not reload on its own after a migration.
- **Straight after the baseline** the API sometimes served the new schemas without a refresh (0.2 to 0.7 s after the commit); it never answered 503. Before a refresh the API answered 404 `PGRST205` (empty cache), 404 `PGRST202` or 406 `PGRST106` (a schema not in the cache).
- **Not seen:** a failed refresh. Neon's answer to one is still unknown; the runner treats any answer but 2xx as a failure.

### Running the proof again

The keys live in `.env.neon-proof.local` at the main checkout's root (git-ignored, never committed): `NEON_STAGING_DATABASE_URL` (the direct address), `NEON_STAGING_API_KEY`, `NEON_STAGING_PROJECT_ID`, `NEON_STAGING_BRANCH_ID`, and for the Data API calls `NEON_PROOF_JWT_PRIVATE_KEY`, `NEON_PROOF_JWT_KID`, `NEON_PROOF_JWKS_URL`. Load them only through `node --env-file`; then `npm run test:neon -w @mango/db` runs `packages/db/stack/neon.proof.test.mts` against the branch (never in CI), and the stack tests ran there with `MW_STACK_DB_URL` set to the branch's address. The keys and the project were for the proof only and were deleted once PR 2f was merged. **Since Neon step 5.7 the stack tests refuse any `MW_STACK_DB_URL` that is not loopback** (`stackUrl()` in `packages/db/stack/helpers.mts`, the 5.6 review's point 2): a proof on a Neon branch would need its own config.
