/**
 * The direct connection's pool handle. A script gets `{ end }` and nothing to
 * query with: every statement goes through runAs() (./index.ts). The pg pool
 * behind it is kept here, out of reach.
 */
import pg from "pg";
import type { DirectConfig } from "./address";

export type DirectPool = { readonly end: () => Promise<void> };

/** The part of a pg pool this entry uses (a fake one in the unit tests). */
export type PgPool = Pick<pg.Pool, "connect" | "end" | "on">;

const inner = new WeakMap<DirectPool, PgPool>();

/** Wraps a pg pool. Its idle errors are dropped: their text may name the host. */
export function poolFrom(pool: PgPool): DirectPool {
  pool.on("error", () => {});
  const handle: DirectPool = Object.freeze({
    end: async () => {
      await pool.end();
    },
  });
  inner.set(handle, pool);
  return handle;
}

export function pgPoolOf(handle: DirectPool): PgPool {
  const pool = inner.get(handle);
  if (!pool) throw new TypeError("direct: not a pool of this entry");
  return pool;
}

export function newPgPool(
  config: DirectConfig,
  options: { max?: number } = {},
): pg.Pool {
  return new pg.Pool({
    ...config,
    max: options.max ?? 2,
    keepAlive: true,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    // A role or setting the address might carry never comes in this way.
    application_name: "mango-direct",
  });
}

/**
 * For the tests: who a pooled connection is between runAs() calls (inside a
 * transaction of its own, then rolled back; it sets nothing).
 */
export async function probe(
  handle: DirectPool,
): Promise<{ who: string; claims: string; pid: number }> {
  const c = await pgPoolOf(handle).connect();
  try {
    await c.query("begin read only");
    const { rows } = await c.query(
      `select current_user::text as who,
              coalesce(current_setting('request.jwt.claims', true), '') as claims,
              pg_backend_pid() as pid`,
    );
    await c.query("rollback");
    return rows[0];
  } finally {
    c.release();
  }
}
