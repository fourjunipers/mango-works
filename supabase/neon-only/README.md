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
apart from its header, the 3-second lock timeout and the column check in its end check. How-to:
[`docs/platform/migration-runner.md`](../../docs/platform/migration-runner.md).
