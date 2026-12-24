# Neon-only migrations

Migrations that run on the new stack (local and Neon) and never on Supabase.
The Supabase CLI reads only `supabase/migrations`, so it never sees this
folder; the migration runner (`npm run migrate`) merges both folders into one
sequence by timestamp. Same file names (`<14-digit timestamp>_<snake_case>.sql`),
same rules: never edit an applied file, never use a timestamp older than the
newest applied one, and a timestamp is used in one folder only.

First file: point 7's Neon-only step (PR 2f), `20261220000100_platform_server_grants.sql`:
the 14 price-writing functions leave `authenticated` and go to `platform_server`.
It was the test setup's `platform-server-grants.sql` in PR 2e, moved here unchanged
apart from its header, the 3-second lock timeout and the column check in its end check.
**Running it again by hand fails since `20270101002960`** (nothing kept): its end check allows `platform_server` the first 14 only, and it now holds 16; run the sixth file instead. How-to:
[`docs/platform/migration-runner.md`](../../docs/platform/migration-runner.md).

Second file: step 4.2's Neon-only step, `20261221000200_platform_better_auth_grants.sql`:
Better Auth's login role (`better_auth_login`, made by the bootstrap) gets its schema,
its four tables and the three `platform_private` functions, nothing else; and PUBLIC
loses USAGE on schema `public` (Mark, 11 Dec 2026), with every role that loses it
listed in the file's header. Its end check refuses any other right of the login role.

Third file: step 4.3's Neon-only step, `20261222000200_platform_better_auth_user_disabled.sql`:
`better_auth_login` gets EXECUTE on `platform_private.user_disabled(uuid)` (the session-create
hook's read-only check), so its reach is four functions. Its end check restates the role's whole
reach and also refuses USAGE on schema `public` held by `platform_server` or Neon's `anonymous`,
by name or through a membership (Fable's N1 on PR 178).

Fourth file: step 4.4's Neon-only step, `20261223000200_platform_better_auth_role_sync_grant.sql`:
`better_auth_login` gets EXECUTE on `platform_private.sync_admin_role(uuid, boolean)` (Moto Mangos'
admin role at sign-in), so its reach is five functions. Its end check restates the role's whole reach
and closes three gaps of the earlier checks (carried fix 3e): Neon's `anonymous` and PUBLIC are checked
against all five functions; CREATE on a database counts as reach; and every grantee of the five must be
the owner or `better_auth_login`, and every grantee of `link_session()` the owner, whatever the role.

Fifth file: step 4.5's Neon-only step, `20261225000200_platform_better_auth_login_end_check.sql`
(carried from Fable's review of step 4.4): nothing granted or revoked, only a tighter end check of
`better_auth_login`. It checks select, insert, update and delete separately on each of Better Auth's
tables (the earlier checks passed a table with SELECT only), that schema `better_auth` holds exactly
`account`, `session`, `user` and `verification`, that no `pg_default_acl` entry is made by or names the
role, and that the role's attributes are `bootstrap.sql`'s (login, noinherit; no superuser, createrole,
createdb, replication or bypassrls). It then restates the fourth file's whole check.

Sixth file: extra charges typed by staff, `20270101002960_platform_staff_charge_grants.sql`:
`platform.add_staff_charge()` and `platform.add_unit_charge()` take an amount from the caller, so they
leave `authenticated` and go to `platform_server`, as the 14 of the first file did. Its end check
restates the first file's for all 16, and that nobody else holds the two.

Seventh file: `20270101003340_platform_sign_in_role.sql`: `better_auth_login` signs people in and may no
longer call `disable_user()` or `wipe_user()`; it counts sign-in tries (`take_sign_in_try()`); locking, unlocking and wiping a person are for the database's
owner. Its end check is the role's whole reach. **The second to fifth files fail when run again by hand**
(nothing kept): they expect the two rights that are gone.
