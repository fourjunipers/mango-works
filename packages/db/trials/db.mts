// Owner connections to the trial database only (never staging or live).
import pg from "pg";
import { need, safe } from "./env.mts";

export function ownerClient(opts: { pooled?: boolean } = {}): pg.Client {
  const u = new URL(need("NEON_TRIALS_OWNER_URL"));
  if (/qafhmdxsodeqkeznafaq|mfaqydyoweerlqsgwnay|supabase/i.test(u.hostname)) throw new Error("refused: not the trial host");
  if (opts.pooled) {
    const [ep, ...rest] = u.hostname.split(".");
    u.hostname = [`${ep}-pooler`, ...rest].join(".");
  }
  return new pg.Client({
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: "mango_trials",
    ssl: { rejectUnauthorized: true },
    keepAlive: true,
  });
}

export async function q<R extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<R[]> {
  const c = ownerClient();
  await c.connect();
  try {
    return (await c.query<R>(text, params)).rows;
  } catch (e: any) {
    throw new Error(`${e.code ?? ""} ${safe(e.message)}`);
  } finally {
    await c.end();
  }
}
