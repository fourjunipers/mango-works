// An account with a password, for tests against the local stack. No route
// makes one (instance.ts: accounts are made by email link, Google and LINE
// only), so it is written straight to Better Auth's tables, as the move from
// Supabase brings such accounts: the user, and a credential account with a
// bcrypt hash. No session is made. Its own file, without import.meta, so
// Playwright can load it. Test code only; loopback only (stack-db.ts).
import bcrypt from "bcryptjs";
import { withLocalStackDb } from "./stack-db.ts";

export async function addPasswordUser(
  input: { email: string; password: string; name?: string; emailVerified?: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const hash = await bcrypt.hash(input.password, 10);
  return withLocalStackDb(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `with made as (
         insert into better_auth."user" (name, email, "emailVerified")
         values ($1, $2, $3) returning id
       )
       insert into better_auth.account ("accountId", "providerId", "userId", password, "updatedAt")
       select id::text, 'credential', id, $4, now() from made
       returning "userId" as id`,
      [input.name ?? "Test Person", input.email.toLowerCase(), input.emailVerified ?? true, hash],
    );
    return rows[0].id;
  }, env);
}
