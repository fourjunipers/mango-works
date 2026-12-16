/**
 * Lists the photo files no row names, read-only, on the local stack only
 * (issue #157; the logic and the refusals are in ./core.mts). From the repo
 * root, with the local stack's address and service key in the app's env
 * file (never staging's or live's):
 *
 *   node --env-file=apps/marketplace/.env.local packages/db/scripts/photo-orphans/run.mts --target local
 *
 * It prints one line per file (bucket, path, created_at) and a count. It
 * deletes nothing and prints no key.
 */
import { allPages } from "../../src/paged.ts";
import { scriptClient } from "../../src/script.ts";
import { listFiles } from "../../src/storage-list.ts";
import { run, type Referenced } from "./core.mts";

const client = (url: string, key: string) => scriptClient(url, key);

process.exitCode = await run({
  argv: process.argv.slice(2),
  env: process.env,
  listBucket: (bucket, url, key) =>
    listFiles(client(url, key).storage, bucket, "", {
      maxDepth: 8,
      maxFiles: 1_000_000,
    }),
  referenced: async (url, key) => {
    const db = client(url, key);
    const shops = await allPages((from, to) =>
      db
        .from("shops")
        .select("id, photos", { count: "exact" })
        .order("id")
        .range(from, to),
    );
    const models = await allPages((from, to) =>
      db
        .from("bike_models")
        .select("id, photos", { count: "exact" })
        .order("id")
        .range(from, to),
    );
    const catalog = await allPages((from, to) =>
      db
        .from("bike_catalog")
        .select("id, stock_photo", { count: "exact" })
        .order("id")
        .range(from, to),
    );
    const named: Referenced = {
      "shop-photos": new Set(shops.flatMap((s) => s.photos)),
      "model-photos": new Set(models.flatMap((m) => m.photos)),
      "catalog-photos": new Set(
        catalog.flatMap((c) => (c.stock_photo ? [c.stock_photo] : [])),
      ),
    };
    return named;
  },
  print: (line) => console.log(line),
  printError: (line) => console.error(line),
});
