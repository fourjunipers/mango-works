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
    file: "photo-delete.test.ts",
    test: "*",
    reason:
      "Uploads, lists and deletes files in Supabase Storage, which the new stack does not have (issue #157; Neon stage 6 moves the photos to R2).",
  },
];
