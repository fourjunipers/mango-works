# Neon spike: results

**Decision: Go (Mark, 23 Nov 2026).**

**Status: finished (24 Nov 2026).** All eight rows have an answer. One part of row 2 (the always-on compute after a whole night) could not be measured cleanly and says so. The recommendation is at the end.

This is stage 1 of `docs/platform/neon-move-plan.md` (§7.1). It answers the plan's eight rows with a number or a yes or no, lists what the plan got wrong, and ends with a go or no-go recommendation for Mark. The spike's code and raw results are not on `main`: they are kept at the git tag `archive/neon-spike-2026-11`, under `spike/neon/` (results in `spike/neon/results/`). Every `spike/neon/…` path below is a path at that tag. Nothing in `apps/` or `packages/` changed, no migration file was edited, and live was never touched.

## What was set up

| Thing | What |
| --- | --- |
| Neon Free project | `mango-spike-free`, organisation "Four Junipers (Start ups)", Singapore, Postgres 17.12 |
| Neon Launch project | `mango-spike-launch`, organisation "Mango Works spike", Singapore, Postgres 17.12, fixed 0.25 CU, scale-to-zero off |
| Netlify site | `mango-neon-spike`, draft deploys only (alias `spike`), functions in `us-east-2` (US East, the default) |
| Supabase side | `mango-works-staging` (Postgres 17.11), through a throwaway shop that has been removed (counts below) |
| Schema on Neon | All 67 migrations on both projects, loaded by `spike/neon/scripts/load-schema.mjs` |
| Clients | Supabase: `@supabase/supabase-js` 2.118.0, as the apps use. Neon: `@neon/neon-js` 0.10.2 (`createClient` with `dataApi.getToken`) |

The same throwaway shop was made on each database through the data API: one owner, 12 vehicle products with 3 units each, a price by the day on each.

## Results

| # | Question | Answer | Against the plan's line | How it was measured |
| --- | --- | --- | --- | --- |
| 1 | Latency from Netlify to Neon against Supabase | Neon's median is 39 to 52 ms **lower** than Supabase's on every call, and its 95th percentile about 520 ms lower. Figures below | **Pass** on all three calls, for both Neon projects | 200 warm calls of each of three calls, against staging, Neon Launch and Neon Free, interleaved from one Netlify function instance in `us-east-2` in one run. 0 failures in 1,800 calls |
| 2 | Cold start | **Free (scale-to-zero): about 2.1 s on the first call after 10 idle minutes, of which about 1.4 s is the sleep.** **Launch (always on): no cold start after 10 minutes, 1 hour or 4 h 45 min; the 8 h 20 min reading is not reliable.** Figures below | Free: **the number is written down** (it is not Neon's "few hundred milliseconds"). Launch: **pass in substance**, with two caveats: any first call on a new connection is slower than a warm one, idle or not, and the overnight reading has to be discounted | First call through the Data API after the idle spell, then five more; a new client each time, from Mark's computer in Thailand |
| 3 | Can a role made in SQL bypass RLS? | **Yes.** `create role service_role nologin bypassrls` works in plain SQL. A token with `role: service_role` sees the shop's 13 products; a signed-in stranger sees 0; the Data API's login role (`authenticator`) has no BYPASSRLS | **Pass** | SQL as `neondb_owner`, then reads of `platform.products` through the Data API with three tokens |
| 4 | Does the Data API apply a role's statement timeout? | **A 10-second call is cancelled at 8.4 s with `57014`.** But not because of the role's setting: see "Timeouts" below | **Pass**, with a caveat | `pg_sleep(10)` through the Data API as `authenticated`; then roles given other values |
| 5 | Does the Data API handle our RPC calls? | **Yes, with one real difference (`.single()`).** `55P03` after 6.3 s, `try_again` at the caller, nothing written; `57014` at 8.3 s; a real `40P01` reaches the caller. Codes, HTTP statuses, messages and times match Supabase | **Pass** on codes and times. One difference to handle: below | 32 shape and error checks and 3 lock tests, the same script against staging and both Neon projects, compared field by field |
| 6 | LINE and Google sign-in through Better Auth | **Yes, both.** Mark signed in with LINE and then Google on 23 Nov 2026 (11:11 and 11:12 UTC); each made its own Better Auth user (2 users, 2 accounts, both linked as staff of the spike shop). For each: the token is ES256 with a `kid`, `sub` = the user's id, `role: authenticated`, 900 s; the Data API ran the call as `authenticated` (login role `authenticator`, 8 s timeout), the database's "who is this" returned that user's id, and RLS showed 1 shop and its 13 products and nothing else. A forged role was refused three ways: a token with its payload changed (401 `PGRST301`), a token signed by another key under our `kid` (401 `PGRST301`), and an update-user request carrying a role field (accepted, but the role claim stayed `authenticated`). LINE's ID token is HS256 with no `kid` and was verified with the channel secret; with the `openid profile` scopes it carries no email | Pass | Real LINE and Google test channels; then a Data API call as that user |
| 7 | pg_cron running the minute hold sweep for 24 hours | **1,440 runs in 1,440 minutes, all succeeded.** No minute missed, no gap other than 60 s, no run overlapping the one before. Median run 3 ms, longest 24 ms, latest start 1.0 s after the minute. The sweep had real work: a second job made a hold every 5 minutes (289 holds), 286 had run out and been released by the end, 3 were still live, and no expired hold was left holding a unit. No session was waiting on a lock at the end | **Pass** | `cron.job_run_details` on the Launch compute, 23 Nov 01:16 to 24 Nov 01:16 UTC (`spike/neon/results/row7.json`) |
| 8 | The rest of the unknowns | Each has an answer: below | **Answered** | See below |

### Row 1: the numbers

Milliseconds, from one Netlify function instance in `us-east-2`, 23 Nov 2026 01:28 to 01:36 UTC. 10 warm-up iterations were thrown away first. 36 invocations, all on one instance, 1 cold start (in the warm-up).

| Call | Database | n | Median | 95th percentile | Min | Max |
| --- | --- | --- | --- | --- | --- | --- |
| Product list (`.from("products").select(…, product_listings(enabled))`) | Supabase staging | 200 | 257.1 | 734.6 | 245.2 | 755.7 |
| | Neon Launch | 200 | 213.4 | 214.6 | 212.9 | 219.5 |
| | Neon Free | 200 | 204.7 | 205.5 | 204.1 | 243.6 |
| Prices (`rpc("pricing_inputs")`, `uuid[]` in, `jsonb` out) | Supabase staging | 200 | 255.8 | 731.4 | 247.0 | 756.3 |
| | Neon Launch | 200 | 216.9 | 218.3 | 215.1 | 221.8 |
| | Neon Free | 200 | 209.3 | 210.5 | 208.4 | 219.5 |
| Booking (`rpc("reserve")`: advisory locks, row locks, writes) | Supabase staging | 200 | 258.7 | 731.5 | 250.0 | 781.5 |
| | Neon Launch | 200 | 217.9 | 220.1 | 217.1 | 239.2 |
| | Neon Free | 200 | 210.0 | 212.8 | 208.6 | 221.1 |

The line (decision 13): Neon's median and 95th percentile must each be no worse than Supabase's by more than 10% or 20 ms, whichever is larger. The limits were 281 to 285 ms on the median and 805 to 808 ms on the 95th percentile. Neon is under Supabase's own figure on every one, so the allowance was never needed.

Three things to know about these numbers:

- **The plan asked for two calls; three were measured.** The product list with its prices is not one query in the app: the Products page reads the products table and then calls `pricing_inputs`. Both were measured, plus the booking.
- **Supabase's 95th percentile is high because 9% of its calls (52 of 600) took about 740 ms instead of about 255 ms.** That is three round trips to Singapore instead of one, which is what a new connection costs. They were spread evenly through the run. Neon had none. The cause was not established; it may be Supabase's gateway closing idle connections. The medians are the like-for-like comparison.
- **Staging is a Supabase Free project** on shared compute, and the Neon Launch project is the smallest size (0.25 CU). At these latencies almost all of the time is the network crossing from US East to Singapore and back, so the size of either database hardly shows.

As the plan says, this answers "is Neon slower than Supabase from the same place", not "how fast will the sites be". Stage 11 measures again from Singapore.

### Row 2: the numbers

Milliseconds, product-list read through the Data API, measured from Mark's computer in Thailand (about 250 ms a round trip when warm). Each cycle uses a new client; the first two calls of any new client are slow, idle or not, because the connection is new.

| Database | Idle spell | Cycles | First call | Second call | Warm |
| --- | --- | --- | --- | --- | --- |
| Free | none (awake control) | 1 | 805 | 766 | about 255 |
| Free | 10.5 minutes, new token each time | 20 | median 2,176 (1,497 to 6,120) | median 909 (745 to 7,679) | median 260 |
| Free | 10.5 minutes, one reused token | 6 | median 2,058 (1,511 to 3,465) | 746 to 1,257 | about 250 |
| Launch | 20 seconds (awake control, 23 Nov) | 3 | 750 to 772 | 734 to 1,025 | about 253 |
| Launch | 20 seconds (awake control, 24 Nov) | 3 | 753, 996, 1,096 | 978 to 1,365 | about 255 |
| Launch | 10 minutes | 4 | 1,073, 1,123, 815, 794 | 748 to 1,043 | about 255 |
| Launch | 61 minutes | 2 | 1,078, 1,079 | 1,281, 771 | about 255 |
| Launch | 4 h 45 min | 1 | 1,180 | 788 | about 255 |
| Launch | 8 h 20 min | 1 | 3,651 (not reliable) | 2,256 | about 250 |

- **Free.** All 26 cold cycles answered correctly; none timed out. The sleep costs about 1.3 to 1.4 s on the first call at the median (first call less the awake control), and the second call is often slow too. One cycle in 26 took 6.1 s and then 7.7 s: inside Playwright's 15-second wait, but close to the 8-second statement timeout.
- **Launch.** A first call on a new connection takes 0.75 to 1.1 s when the database was used 20 seconds before, and 0.8 to 1.2 s after 10 minutes, an hour or 4 h 45 min of quiet. Those ranges overlap, so no cost of idleness was found on the always-on compute. The compute itself was never idle in the strict sense: row 7's cron job ran on it every minute throughout.
- **The 8 h 20 min reading is discounted.** Mark's computer was in and out of standby during that night, and a name lookup from it failed eight seconds after the reading, so the 3.65 s is as likely the computer's network waking as anything at Neon. It was not measured again: the Launch project is deleted by 26 Nov. The 4 h 45 min reading stands in for "after a night" (it was meant to be 8 h 20 min; Mark's row 6 sign-ins fell inside it).
- **Two Launch attempts were thrown away as the method's fault:** one signed a new token for the first call (slow with no idle spell too), and one reused a one-hour token that ran out during the 61 idle minutes (401 `PGRST303`). The Free awake control counts one cycle only, because its later cycles ran back to back in one process and reused the connection.
- **What this was not:** a measurement from a Netlify function. A function instance that has been idle starts cold itself; stage 11 measures the sites end to end.

### Row 5: what matches and what does not

**Lock behaviour (the gate tests' checks), all the same on Supabase and Neon:**

| Test | Supabase staging | Neon Free | Neon Launch |
| --- | --- | --- | --- |
| `reserve()` as staff against a held product lock | `55P03`, HTTP 500, 6,891 ms | `55P03`, HTTP 500, 6,269 ms | `55P03`, HTTP 500, 6,258 ms |
| `reserve()` online (service role) against the same lock | `55P03`, HTTP 500, 7,136 ms | `55P03`, HTTP 500, 6,889 ms | `55P03`, HTTP 500, 7,343 ms |
| Caller's answer (the code of `lib/try-again.ts`) | `try_again` | `try_again` | `try_again` |
| Rows written | none | none | none |
| A statement held past 8 s (`save_product_pricing()` against a locked row) | `57014`, HTTP 500, 8,325 ms | `57014`, HTTP 500, 8,281 ms | `57014`, HTTP 500, 8,256 ms |
| A real deadlock (`save_product_extras()` made the victim) | `40P01`, HTTP 500, 1,319 ms | `40P01`, HTTP 500, 1,257 ms | `40P01`, HTTP 500, 1,257 ms |

`reserve()` keeps `lock_timeout=6s` on Neon. The repo has no database test today that produces a real `40P01` or `57014` at a caller (only mocked unit tests), so the spike provoked both itself, the same way on each side.

**Shapes and errors.** 32 checks: table reads with an embedded relation, `count`, `.in()`, `.range()`, `.schema("public")`; RPCs with `uuid[]`, `jsonb`, defaulted arguments, `returns table`, boolean, void; `tstzrange`, `timestamptz`, enum and `int[]` columns; and errors `P0001`, `22023`, `42501`, `23505`, `23502`, `22P02`, `PGRST202`, `PGRST205`, `PGRST106`. HTTP statuses and Postgres codes match on all of them except one.

**The one real difference: `.single()`.** When the result is not exactly one row, PostgREST answers HTTP 406 with `PGRST116`. The Neon Data API answers HTTP 200: with no rows it returns `null` and no error, and with many rows it returns the first row and no error. The apps call `.single()` in 35 places (and 178 in tests). Any of them that relies on the error (for "not found", or for "this must be unique") would behave differently. This needs a decision in stage 5: check the result in `packages/db`, or change those calls.

**Small differences, text only:** Neon's `42501` has no "GRANT …" hint; its "function not found" and "schema not exposed" messages are worded differently. The codes are the same.

### Timeouts (row 4 in full)

- Enabling the Data API creates three roles: `authenticator` (the login role, `statement_timeout=8s`), `authenticated` (8 s) and `anonymous` (3 s).
- **Every request runs with the login role's 8 seconds, whatever role the token names.** `anon` set to 3 s and `service_role` set to 4 s both ran 5 and 6 second calls to the end, and both reported `statement_timeout = 8s`. PostgREST applies the token role's own settings; Neon does not.
- **We cannot change it.** `alter role authenticated …` and `alter role authenticator …` are refused (`42501`): Neon's service role made those roles, not ours.
- A function's own `set statement_timeout` shows inside the function but does not cancel the running call (plain Postgres behaviour; PostgREST 12 hoists it, Neon does not).
- A function's own `set lock_timeout` works: that is the 6-second rule, proven in row 5.

So the 6-seconds-under-8 rule in CLAUDE.md holds on Neon today. It holds because Neon's default happens to equal Supabase's, and it cannot be set per role. That is fine for the move and worth a line in the runbook.

### Row 8: the rest

| Unknown | Answer |
| --- | --- |
| `anon` against `anonymous` | A request with **no token is refused (HTTP 401)**; it does not run as `anonymous`. A token with no `role` claim runs as `anonymous`. A token with `role: anon` runs as `anon` once `anon` is granted to `authenticator`. So the public (signed-out) path needs a signed `role: anon` token, as Supabase's anon key is today. The 207 grants to `anon` stay as they are |
| Transaction advisory locks through the pooler | **Work.** A second pooled session cannot take a `pg_advisory_xact_lock` that the first holds, and can after its commit. A product lock held through the pooler made a booking through the Data API wait 2.8 s and then succeed |
| Session `SET` through the pooler (plan §3.4, pitfall 2) | **Accepted, and it leaks:** a `set statement_timeout` on one pooled client was seen by another client. The pitfall is real. `set local` inside a transaction is the only safe form |
| Way B (a direct connection with `set local role` and claims) | Works for `service_role` through the pooler; role and claims are gone after commit. **It cannot be done for `authenticated`:** we may not grant Neon's `authenticated` role to a login role of our own (`42501`) |
| PostGIS and btree_gist in schema `extensions` | **Yes.** PostGIS 3.5.7, btree_gist 1.7 and pgcrypto 1.3 all install into `extensions`; the two GiST exclusion constraints exist and bookings go through them |
| Type generation | **Works with today's tool.** `supabase gen types typescript --db-url <Neon address> --schema public,platform` (CLI 2.121.0, 8 seconds) gives the repo's `database.types.ts` text for text, apart from the `graphql_public` block. The address needs `channel_binding` removed or the CLI is refused |
| Does a minute's cron keep a Free compute awake? | **Yes, it keeps it awake.** With the minute hold sweep scheduled on the Free project (`cron.database_name = neondb`, pg_cron 1.6) and no connection from outside, Neon's API reported the compute `active` on all 106 minute readings, and the job ran 107 times in 107 minutes with no gap (23 Nov, 11:20 to 13:06 UTC). Within five minutes of unscheduling it the compute was `idle` again. The plan's guess is right: a minute job on Free means awake all month, 0.25 CU for about 730 hours = about 182 CU-hours against 100 free, so the sweep cannot be scheduled on a Free staging project. The test used about 0.45 CU-hours by arithmetic (107 minutes at 0.25 CU); Neon's own counter had moved by 870 compute-seconds (0.24 CU-hours) twelve minutes after the end and lags. The job is unscheduled; the setting is left in place until the project is deleted |
| Free limits against staging | Free is 1 GB and 100 CU-hours a project. Staging's database is 31 MB. The full schema on Neon is 20 MB |

## What the plan got wrong, or did not foresee

1. **Neon's `auth` schema is closed to us (§3.2, §6.3).** Once the Data API is enabled, schema `auth` belongs to Neon's own admin role. We cannot create a table or function in it, our roles have no USAGE on it and we cannot grant it, and `auth.uid()` called from a security-definer function through the Data API returns null. There is no `auth.role()`. The plan expected `pg_session_jwt` to supply `auth.uid()`; it does not, for us.
2. **The fix is small and is the plan's own decision 10.** The Data API sets the transaction setting `request.jwt.claims` from the checked token, exactly as PostgREST does (undocumented by Neon). The "who is calling" functions read that setting. In the spike, two stand-in functions (`spike_auth.uid()`, `spike_auth.role()`) did this and every policy, booking function and audit row worked. Stage 2's baseline must point all 58 `auth.uid()` and 16 `auth.role()` calls at our own functions before the schema can load on Neon at all, not as a later tidy-up.
3. **`auth.users` cannot exist on Neon** for the same reason. The 13 references (7 foreign keys, 2 triggers, joins) must point at our own users table in the baseline. The plan has users moving to Better Auth's tables; this makes it a hard requirement of stage 2.
4. **Enabling the Data API on a database that already has an `auth` schema was not tried,** and probably fails. The order on Neon is: enable the Data API on the empty database, then load the schema.
5. **No token is not `anonymous` (§3.2).** See row 8. The plan's two options collapse to one: issue a signed `role: anon` token.
6. **Role timeouts (§2, §3.4 pitfall 7).** The plan asked whether the Data API applies a role's timeout. It does not, and the roles cannot be altered; the login role's 8 s applies to all.
7. **We cannot administer Neon's roles.** `neondb_owner` cannot alter `authenticated` or `authenticator`, or grant `authenticated` to another role. So §3.3's `app_authenticator` (a login role that is a member of `anon` and `authenticated`) cannot be built as written. If the fallback of §7.2 (our own PostgREST) is ever needed, it needs roles of our own with other names, or the Data API left off.
8. **pg_cron in migrations fails on Neon (§1 row 9, §7.3).** The migrations create pg_cron "if it is available". On Neon it is listed as available in every database but can only be created in the one that `cron.database_name` names (default `postgres`), so the migration stops. The plan already moves scheduling out of the migrations; the baseline must also drop the `create extension`.
9. **`cron.database_name` can only be set through Neon's API** (or CLI), followed by a compute restart. There is no Console setting. Stage 7 needs an API key and one call per environment.
10. **The Data API's schema cache does not refresh itself.** A new function or table is not visible through the API until the cache is refreshed through Neon's API or Console; `NOTIFY pgrst` does nothing. On Supabase this is automatic. Every migration run on Neon must end with a refresh, and stage 2's migration tool should do it.
11. **Exposed schemas and the extra search path could not be set in the Console.** Its list offered only `auth` and `public`, because it was last read before the schema was loaded, and it has no search-path field. Both were set through Neon's API. This was a stale list, not a missing USAGE grant.
12. **There is no role called `postgres`,** as the plan says, and three `alter default privileges for role postgres` statements name it. New objects on Neon get no grants by default, so the default-grants rule holds without them. *(Corrected 8 Dec 2026, PR 2d: true of tables and sequences, not of functions, which PUBLIC may execute by Postgres' default; and `service_role`'s three defaults in `platform` are kept in the baseline, without `for role postgres`. See the plan's point 12.)*
13. **`.single()` differs** (row 5). Not foreseen.
14. **Three migrations check function bodies by md5** before replacing them (`20261117000200`, `20261118000100` and `20261119000100`). Any baseline that renames `auth.uid()` inside those bodies must be built from the final schema, not by replaying those migrations.
15. **Better Auth does not check LINE's ID token signature in the redirect flow** (1.7.27 decodes the token it receives from LINE's token endpoint). That is why LINE's HS256 does not break it. The spike adds its own HS256 check with the channel secret; the real build should keep one.
16. **Netlify:** a new site in the team starts with team-login protection on every deploy, which blocks Neon from reading the key file and the providers from reaching the callbacks. It was switched off for the spike site only. Draft deploys cost no credits (190.9 before, 190.8 after the first). Function calls do cost credits: the balance was 188 after the whole spike against 190.9 before, so the spike used at most 2.9 credits. That is an upper bound, because other sites in the team use credits too.
17. **A Free compute's cold start is not "a few hundred milliseconds" (§7.1 row 2).** Measured through the Data API it adds about 1.4 s to the first call, and the second call is often slow too; one cycle in 26 took 6 to 8 s.
18. **The always-on line for row 2 cannot be met as written.** "The first call is no slower than the rest" fails for any new connection, idle or not: a new client's first two calls take 0.75 to 1.1 s against 0.25 s warm, on Neon and (row 1's slow 9%) on Supabase. The useful line is "no slower than a new connection to a database in use", and that one was met.

The spike loaded the migrations with four changes made in memory as each file was sent (no file was edited): `for role postgres` to the current role; the pg_cron check made false; `auth.users`, `auth.identities`, `auth.uid()` and `auth.role()` pointed at the stand-ins; and the md5 checks made to allow for that.

## Recommendation

**Decision: Go (Mark, 23 Nov 2026).** The paragraph below is the recommendation it was made on.

**Go.** Nothing measured stops the move, and seven of the eight rows pass outright. Neon is faster than Supabase from today's function region on every call. The lock rules behave the same through the Data API (`55P03` after 6 s, `try_again`, nothing written; `57014` and `40P01` unchanged). A `service_role` that bypasses RLS can be made in plain SQL, and the 8-second timeout is in place. LINE and Google both sign in through Better Auth, with RLS seeing the right user and a forged role refused. pg_cron ran the minute sweep 1,440 times in 24 hours without a miss. Row 2 is the soft one: the always-on compute showed no cold start after 10 minutes, an hour or 4 h 45 min, but the whole-night reading was spoiled by the measuring computer and was not repeated, so stage 11 should watch the first request of the morning. The surprises are in the access model's plumbing (points 1 to 7 below the results) and in `.single()`; each has a known, small answer that fits decisions the plan already made. They make stage 2 larger than planned (our own "who is calling" functions and users table in the baseline, a schema-cache refresh after every migration run) and none is a reason to stop. Two things the plan should now say outright: staging on Neon Free cannot run the minute sweep (it keeps the compute awake, about 182 CU-hours against 100), and its first request after a quiet spell takes about 2 seconds, occasionally 6 to 8.

## Staging: before and after

The spike made one throwaway shop on `mango-works-staging` (slug `neon-spike-32f982c7`, one user), ran row 1 and row 5's Supabase side against it, and removed it. It was removed over the direct connection, because `audit_events.tenant_id` is `on delete restrict` and no API role may delete audit rows.

| | Tables counted | Rows |
| --- | --- | --- |
| Before the spike (23 Nov 2026, 01:28 UTC) | 91 | 4,487 |
| With the shop | 91 | 5,512 |
| After removal | 91 | 4,487 |

Every table in `platform`, `public`, `auth` and `storage` was counted; no table's count differs between before and after (`spike/neon/results/counts-staging-*.json`). Removed: 1 tenant with 513 audit rows, 213 reservations, 212 unit blocks, 41 units, 13 products, 1 membership; 1 user with its profile, identity and sessions. Left behind for those ids: 0 tenants, 0 audit rows, 0 users, 0 profiles. No migration was run on staging. After the removal the spike made one read-only query there (the database size) and nothing else.

## Clean-up list

Mark does the deleting. **Item 1 is done:** the Launch project and the organisation "Mango Works spike" were deleted on 23 Nov 2026 (US time; 24 Nov in Bangkok), and its two cron jobs went with it. The rest is in hand. On the Free project the cron job is unscheduled.

| # | What Mark deletes | Where | When |
| --- | --- | --- | --- |
| 1 | **Project `mango-spike-launch`, then the organisation "Mango Works spike"** (the only paid thing; about $0.64 a day) | Neon Console | **Deleted, 23 Nov 2026** (US time; 24 Nov in Bangkok) |
| 2 | Project `mango-spike-free` (never `faregoblin`) | Neon Console, organisation "Four Junipers (Start ups)" | Now |
| 3 | The two project-scoped API keys | Neon Console, each organisation's Settings, API keys | With the projects |
| 4 | Site `mango-neon-spike` (its environment variables go with it) | Netlify, team FourJumipers | Now |
| 5 | LINE Login channel "Neon spike" | LINE Developers Console, provider Four Junipers | Now |
| 6 | Google Cloud project `mango-neon-spike` (its OAuth client goes with it) | Google Cloud Console | Now |
| 7 | `spike/neon/.env`, `.env.spike`, `.env.netlify`, `.state/`, `.netlify/` and `node_modules/` in the worktree | Local disk (all git-ignored) | With the worktree |

Staging needs nothing: it is as it was.
