/**
 * The database tests that need Supabase itself, and so are skipped on the
 * new stack (MW_DB_STACK=new): GoTrue, Storage, pg_cron and the feeder
 * triggers on auth.users and auth.identities (neon-move-plan.md §4, PR 2e).
 * A closed list: every other test runs on both stacks, unchanged.
 *
 * `test` is the test's full name, its describe blocks and its own name
 * joined by " > ", or "*" for every test of the file (the file is then not
 * run at all on the new stack). tests/stack-skips.test.ts checks that each
 * entry still names a test there is; tests/db/stack-skips-setup.ts skips
 * them and fails a file whose entry matched no test.
 */
export type StackSkip = {
  file: string;
  test: string;
  reason: string;
};

export const STACK_SKIPS: readonly StackSkip[] = [
  {
    file: "availability.test.ts",
    test: "holds > the sweep is scheduled every minute",
    reason:
      "pg_cron: reads cron.job. The baseline schedules no job (allow-list, pg_cron); stage 7 schedules them on live only. The sweep itself runs on both stacks (the test before it)",
  },
  {
    file: "caller-functions.test.ts",
    test: "no direct auth.uid(), auth.role() or auth.jwt() use is left in public, platform or platform_private > the check reads all three schemas: it sees a use in each kind of object, then the use is taken away",
    reason:
      "The auth schema: Supabase's sign-in server owns it, and the new stack has none (on Neon it belongs to Neon; the baseline names nothing in it, checked by baseline.stack.test.mts). It makes objects that call auth.uid(), auth.role() and auth.jwt() to show the check sees them; the check itself (the test before it) runs on both",
  },
  {
    file: "caller-functions.test.ts",
    test: "stage 2a (20261124000100_platform_orders): nothing new reads auth.*, and nothing points at auth.users > no column of the six tables has a key to auth.users",
    reason:
      "The auth schema: Supabase's sign-in server owns it, and the new stack has none (on Neon it belongs to Neon; the baseline names nothing in it, checked by baseline.stack.test.mts). The key check needs the schema to exist",
  },
  {
    file: "caller-functions.test.ts",
    test: "app_uid() and app_role() > answer what auth.uid() and auth.role() answer for anon, a signed-in owner and staff, the service role and no request",
    reason:
      "The auth schema: Supabase's sign-in server owns it, and the new stack has none (on Neon it belongs to Neon; the baseline names nothing in it, checked by baseline.stack.test.mts). It compares with Supabase's own auth.uid() and auth.role(); the answers of app_uid() and app_role() themselves are checked on both by the tests after it",
  },
  {
    file: "caller-functions.test.ts",
    test: "app_uid() and app_role() > answer the same as auth.uid() and auth.role() for malformed claims, {}, a sub that isn't a uuid and a role that isn't a string, as the owner, authenticated and the service role",
    reason:
      "The auth schema: Supabase's sign-in server owns it, and the new stack has none (on Neon it belongs to Neon; the baseline names nothing in it, checked by baseline.stack.test.mts). It compares with Supabase's own auth.uid() and auth.role()",
  },
  {
    file: "users-table.test.ts",
    test: "the feeders keep platform.users equal to auth.users > auth.users and auth.identities carry exactly the four feeders",
    reason:
      "The auth schema: Supabase's sign-in server owns it, and the new stack has none (on Neon it belongs to Neon; the baseline names nothing in it, checked by baseline.stack.test.mts). The four feeder triggers are on Supabase's auth tables and left out of the baseline (allow-list); on the new stack the test setup puts the same four on its stand-in, so what they do is tested on both",
  },
  {
    file: "users-table.test.ts",
    test: "the keys > nothing in public, platform or platform_private points at auth.*",
    reason:
      "The auth schema: Supabase's sign-in server owns it, and the new stack has none (on Neon it belongs to Neon; the baseline names nothing in it, checked by baseline.stack.test.mts). The key check needs the schema to exist; that no function body reads auth.users (the test after it) runs on both",
  },
  {
    file: "scheduled-jobs-held.test.ts",
    test: "whole-shop snapshots and the scheduled jobs (item 7) > holdJobsOff() pauses the sweep and the close and archive jobs, and puts each back as it was",
    reason:
      "pg_cron: reads or pauses jobs in cron.job. The baseline schedules none (allow-list, pg_cron); stage 7 schedules them on live only. The pause of the test helpers (holdJobsOff()) has no job to pause there",
  },
  {
    file: "scheduled-jobs-held.test.ts",
    test: "whole-shop snapshots and the scheduled jobs (item 7) > h3: every pg_cron job that runs one of the booking jobs is held off, the archive job too, read from cron.job's commands, not from BOOKING_JOBS",
    reason:
      "pg_cron: reads or pauses jobs in cron.job. The baseline schedules none (allow-list, pg_cron); stage 7 schedules them on live only. The pause of the test helpers (holdJobsOff()) has no job to pause there",
  },
  {
    file: "scheduled-jobs-held.test.ts",
    test: "whole-shop snapshots and the scheduled jobs (item 7) > h2: holdJobsOff() waits for a run already going before it settles",
    reason:
      "pg_cron: reads or pauses jobs in cron.job. The baseline schedules none (allow-list, pg_cron); stage 7 schedules them on live only. The pause of the test helpers (holdJobsOff()) has no job to pause there",
  },
  {
    file: "scheduled-jobs-held.test.ts",
    test: "whole-shop snapshots and the scheduled jobs (item 7) > h5: a run that starts in the second after the pause (pg_cron's list not read again yet) is waited out too",
    reason:
      "pg_cron: reads or pauses jobs in cron.job. The baseline schedules none (allow-list, pg_cron); stage 7 schedules them on live only. The pause of the test helpers (holdJobsOff()) has no job to pause there",
  },
  {
    file: "scheduled-jobs-held.test.ts",
    test: "whole-shop snapshots and the scheduled jobs (item 7) > S1: restore is handed back before the wait, so a beforeAll that times out waiting still puts the jobs back in its afterAll",
    reason:
      "pg_cron: reads or pauses jobs in cron.job. The baseline schedules none (allow-list, pg_cron); stage 7 schedules them on live only. The pause of the test helpers (holdJobsOff()) has no job to pause there",
  },
];
