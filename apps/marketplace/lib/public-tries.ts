import "server-only";
import { createAdminClient } from "@mango/db/admin";

/**
 * One try of a public page's limit, counted in the database, so all servers
 * share the count (platform.take_public_try(), 20270101003320; the key is
 * kept hashed). False over the limit, and when the count can't be asked: what
 * is counted here costs money.
 */
export async function publicTry(
  key: string,
  limit: number,
  seconds: number,
): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .schema("platform")
    .rpc("take_public_try", { p_key: key, p_limit: limit, p_seconds: seconds });
  return !error && data === true;
}
