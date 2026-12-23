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

/**
 * Only cases that call Storage skip. Mark, 16 Dec 2026: photo-delete.test.ts's
 * ten of issue #157, and the exact-name pin of issue #280 (point 6),
 * approved by name the same day. Mark, 17 Dec 2026: the encoded-name pin of
 * issue #284 (A), approved by name. Mark, 22 Dec 2026: one case of
 * security-fixes-1.test.ts, approved by name (an upload with a user's own
 * token is refused); nothing else of that file skips.
 */
const STORAGE_REASON =
  "Uploads, lists or deletes files in Supabase Storage, which the new stack does not have (issue #157; Neon stage 6 moves the photos to R2).";

export const STACK_SKIPS: readonly StackSkip[] = [
  {
    file: "photo-delete.test.ts",
    test: "Storage, the cause: a delete with the owner's own token > answers [] with no error, and the file stays",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, the cause: a delete with the owner's own token > a service-role remove() answers each deleted object by its full path",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > deletes the shop's own photo",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > deletes a model's photo in that model's folder",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > a file already gone counts as deleted",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > list()'s prefix search: a longer name with the same start doesn't keep a file that is gone",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > the exact-name check: Storage's not-found for the exact name counts as deleted, and its upper-case twin stays",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > another shop's photo is refused, and stays",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > a path that climbs out of the shop's folder is refused, and the file stays",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotos() > another model's photo in the same shop is refused, and stays",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotoFolder() > empties one shop's folder, subfolders included, and leaves another's",
    reason: STORAGE_REASON,
  },
  {
    file: "photo-delete.test.ts",
    test: "Storage, deletePhotoFolder() > info() finds a name with ? only by its encoded path",
    reason: STORAGE_REASON,
  },
  {
    file: "security-fixes-1.test.ts",
    test: "M3: the hidden vendor area > an owner's upload into the shop's own folder is refused, and the two delete policies remain",
    reason: STORAGE_REASON,
  },
];
