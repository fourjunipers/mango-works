/**
 * Neon step 5.8: what in a built app's server bundle loads pg (or a
 * Postgres adapter), read from the build output. Used by
 * packages/db/built/*.built.test.mts after each real build: neither app's
 * built proxy may contain pg, because Netlify runs proxy.ts as an Edge
 * Function (Deno). Test code only.
 *
 * Next 16 builds the proxy as `.next/server/middleware.js` with its trace,
 * `middleware.js.nft.json`: the chunks it loads, and every file of
 * node_modules it may load at run time. pg is a server external, so it is
 * never inlined: a chunk loads it by name (Turbopack: `e.y("pg-<hash>")`),
 * and the trace lists `node_modules/pg/…`. Either counts. Checked against
 * the Better Auth route, which does use pg, so the finder is seen to work.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/** node_modules files of pg, its parts, or a database adapter. */
const TRACED = /(^|\/)node_modules\/(pg|pg-[a-z0-9-]+|kysely|@better-auth\/kysely-adapter|@neondatabase\/[^/]+|postgres)\//;
/** A chunk loading pg (or an adapter) by name, as Turbopack or webpack write it. */
const LOADED =
  /\b[a-zA-Z_$][\w$]*\.[a-z]\(\s*["'](pg|pg-pool|kysely)(-[0-9a-f]{8,})?["']|\brequire\(\s*["'](pg|pg-pool|kysely)["']\s*\)/;

/**
 * Every file of one server entry's bundle (e.g. "middleware" or
 * "app/auth/api/[...all]/route") that loads pg or an adapter, and every such
 * package file its trace lists, as paths under `.next/server`. Throws if the
 * entry or its trace is missing (a check of nothing must not pass).
 */
export function pgInServerEntry(nextDir: string, entry: string): string[] {
  const server = join(nextDir, "server");
  const file = join(server, `${entry}.js`);
  const trace = `${file}.nft.json`;
  if (!existsSync(file) || !existsSync(trace))
    throw new Error(`no ${entry}.js with its trace under ${server}`);
  const traced: string[] = JSON.parse(readFileSync(trace, "utf8")).files;
  const found: string[] = [];
  for (const path of traced) {
    const norm = path.replaceAll("\\", "/");
    if (TRACED.test(norm)) found.push(norm);
  }
  const ownFiles = [file, ...traced.filter((p) => !p.includes("node_modules")).map((p) => join(dirname(file), p))];
  for (const own of ownFiles) {
    if (!existsSync(own) || !/\.m?js$/.test(own)) continue;
    if (LOADED.test(readFileSync(own, "utf8")))
      found.push(relative(server, own).replaceAll("\\", "/"));
  }
  return found;
}
