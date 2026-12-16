/**
 * The read-only photo orphan listing's logic (issue #157): the files in the
 * three photo buckets that no row names (`shops.photos`,
 * `bike_models.photos`, `bike_catalog.stock_photo`). Before #157 a vendor's
 * delete was refused by Storage while the action said it worked, so a photo
 * the owner removed may still be stored; a photo uploaded to a form that was
 * never saved shows here too (its `created_at` helps tell them apart).
 *
 * **Local stack only** (`--target local`, and a loopback address): it reads
 * with the service-role key and deletes nothing. Running it against staging
 * or live, and any clean-up, is a separate step on Mark's word.
 *
 * Pure: the listing, the rows and the output are passed in (./run.mts wires
 * the real ones). It prints paths and dates, never the key, not even inside
 * an error.
 */

export const PHOTO_BUCKETS = [
  "shop-photos",
  "model-photos",
  "catalog-photos",
] as const;
export type PhotoBucket = (typeof PHOTO_BUCKETS)[number];

export type StoredFile = { path: string; createdAt: string | null };
export type Orphan = StoredFile & { bucket: PhotoBucket };
export type Referenced = Record<PhotoBucket, Set<string>>;

const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/;
const USAGE = "Name the target: --target local (the local stack only).";

/** Exactly `--target local`. */
export function parseArgs(
  argv: readonly string[],
): { ok: true } | { ok: false; error: string } {
  const target =
    argv.length === 2 && argv[0] === "--target"
      ? argv[1]
      : argv.length === 1 && argv[0].startsWith("--target=")
        ? argv[0].slice("--target=".length)
        : undefined;
  if (target === "local") return { ok: true };
  return { ok: false, error: USAGE };
}

/** The stored files no row of their bucket names, bucket by bucket, oldest first. */
export function findOrphans(
  files: readonly Orphan[],
  referenced: Referenced,
): Orphan[] {
  return files
    .filter((f) => !referenced[f.bucket].has(f.path))
    .sort(
      (a, b) =>
        a.bucket.localeCompare(b.bucket) ||
        (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
        a.path.localeCompare(b.path),
    );
}

export type RunDeps = {
  argv: readonly string[];
  env: Record<string, string | undefined>;
  /** Every file in the bucket, or null if it can't be listed in full. */
  listBucket: (
    bucket: PhotoBucket,
    url: string,
    key: string,
  ) => Promise<StoredFile[] | null>;
  /** Every path the rows name, by bucket. */
  referenced: (url: string, key: string) => Promise<Referenced>;
  print: (line: string) => void;
  printError: (line: string) => void;
};

/** The exit code: 0 with the list printed, 1 for anything else. */
export async function run(deps: RunDeps): Promise<number> {
  const args = parseArgs(deps.argv);
  if (!args.ok) {
    deps.printError(args.error);
    return 1;
  }
  const url = deps.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = deps.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!LOCAL.test(url)) {
    deps.printError(
      "NEXT_PUBLIC_SUPABASE_URL is not a local stack (http on 127.0.0.1, localhost or [::1]): nothing read.",
    );
    return 1;
  }
  if (key === "") {
    deps.printError("SUPABASE_SERVICE_ROLE_KEY is not set: nothing read.");
    return 1;
  }
  try {
    const files: Orphan[] = [];
    for (const bucket of PHOTO_BUCKETS) {
      const listed = await deps.listBucket(bucket, url, key);
      if (listed === null) {
        deps.printError(`${bucket} could not be listed in full.`);
        return 1;
      }
      files.push(...listed.map((f) => ({ ...f, bucket })));
    }
    const orphans = findOrphans(files, await deps.referenced(url, key));
    for (const o of orphans)
      deps.print(`${o.bucket}\t${o.path}\t${o.createdAt ?? "-"}`);
    deps.print(
      `${orphans.length} file${orphans.length === 1 ? "" : "s"} no row names (of ${files.length} stored). Nothing was deleted.`,
    );
    return 0;
  } catch {
    // An error's text could carry anything a client put in it: a fixed line.
    deps.printError("The listing failed: nothing was deleted.");
    return 1;
  }
}
