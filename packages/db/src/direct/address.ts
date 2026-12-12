/**
 * The direct connection's address (neon-move-plan.md row 5.4): read here and
 * nowhere else. MW_DIRECT_DATABASE_URL lives in an env file that is never
 * committed; it is given to pg as its parts, so pg never parses it (and an
 * address it would read differently, with a `host=` or `options=` in its
 * query, is refused). No message here repeats the address or any part of it.
 *
 * Locally (a loopback host) the connection has no TLS; anywhere else it has
 * TLS with the server's certificate checked, whatever the address asks.
 */
import type { PoolConfig } from "pg";

export const DIRECT_ADDRESS_VARIABLE = "MW_DIRECT_DATABASE_URL";

export type DirectConfig = Pick<
  PoolConfig,
  "host" | "port" | "user" | "password" | "database"
> & { ssl: false | { rejectUnauthorized: true } };

export type DirectAddress =
  { ok: true; config: DirectConfig } | { ok: false; message: string };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const QUERY_ALLOWED: Record<string, Set<string>> = {
  sslmode: new Set(["require", "verify-full"]),
  channel_binding: new Set(["require", "prefer"]),
};

const refuse = (why: string): DirectAddress => ({
  ok: false,
  message: `${DIRECT_ADDRESS_VARIABLE} ${why}.`,
});

export function directAddress(
  env: Record<string, string | undefined> = process.env,
): DirectAddress {
  const text = env[DIRECT_ADDRESS_VARIABLE];
  if (!text) return refuse("is not set");
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return refuse("is not an address");
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:")
    return refuse("is not a postgres address");
  if (!u.hostname) return refuse("names no host");
  if (u.hash) return refuse("has a fragment");
  for (const [key, value] of u.searchParams)
    if (!QUERY_ALLOWED[key]?.has(value))
      return refuse("has a query part other than sslmode and channel_binding");
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!database || database.includes("/")) return refuse("names no database");
  const port = u.port ? Number(u.port) : 5432;
  const local = LOOPBACK.has(u.hostname);
  return {
    ok: true,
    config: {
      host: u.hostname.replace(/^\[|\]$/g, ""),
      port,
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database,
      ssl: local ? false : { rejectUnauthorized: true },
    },
  };
}
