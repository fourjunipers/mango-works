// The local stack's database for a Playwright spec (Neon step 5.7): the
// built-app order specs make their shop as the stack's owner and read back
// what the order functions wrote. testing/stack.mts can't be loaded by
// Playwright (it uses import.meta), so this file holds only the one
// connection, behind the same loopback rule.
import pg from "pg";
import { assertLocal } from "./local-address.ts";

/** One client on MW_STACK_DB_URL (loopback only), closed after `fn`. */
export async function withLocalStackDb<T>(
  fn: (c: pg.Client) => Promise<T>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  const url =
    env.MW_STACK_DB_URL ??
    "postgresql://postgres:postgres@127.0.0.1:55532/postgres";
  assertLocal(url, "MW_STACK_DB_URL");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
