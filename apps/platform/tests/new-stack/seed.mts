/**
 * The platform's demo seed (scripts/seed.mts) on the LOCAL new stack, with
 * real Better Auth users (Neon step 4.6):
 *
 *   MW_STACK_* as for the database tests (docs/platform/new-stack.md), then
 *   npm run seed:new-stack -w @mango/platform
 *
 * The seed itself is unchanged; this passes it Better Auth's side of the
 * sign-in server (SeedSignIn):
 *   - each demo user is made by our Better Auth instance
 *     (@mango/db/testing/sign-in-users): an email sign-up with
 *     DEMO_PASSWORD, its verification link followed, then a sign-in, so the
 *     session insert's trigger links them to platform.users and the
 *     profile. A user already there gets the password and name again. So
 *     every demo user can sign in to the app with DEMO_PASSWORD once the
 *     sign-in switch is on;
 *   - a demo member acts as themself: a password sign-in through Better
 *     Auth, then the signer's token for that user (and, for the 14
 *     price-writing functions, a platform_server token: priceWriterFetch),
 *     as the platform's server signs them.
 *
 * Test code (it signs the stack's own tokens, so it lives under tests/; the
 * booking boundary test keeps @mango/db/testing out of app code). It runs
 * against the local stack only: newStack() refuses any other address, and
 * the seed's own check refuses anything but a local API address.
 */
import { createClient } from "@supabase/supabase-js";
import {
  memberToken,
  newStackEnv,
  priceWriterFetch,
  startRestProxy,
} from "@mango/db/testing";
import {
  createSignInUser,
  endSignInUsers,
  resetSignInUser,
  signInUsersByEmail,
  signInWithPassword,
} from "@mango/db/testing/sign-in-users";

process.env.MW_DB_STACK = "new";
// The API address (the proxy) and the stack's tokens in place of the keys.
Object.assign(process.env, newStackEnv());

const password = process.env.DEMO_PASSWORD;
const proxy = await startRestProxy();
try {
  const seed = await import("../../scripts/seed.mts");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  await seed.main({
    existingUsers: () => signInUsersByEmail(),
    async putUser(user, existingId) {
      if (existingId) {
        await resetSignInUser(existingId, user);
        return existingId;
      }
      return createSignInUser(user);
    },
    async signedInAs(email) {
      const id = await signInWithPassword(email, password!);
      return createClient(url, memberToken(id), {
        auth: { persistSession: false, autoRefreshToken: false },
        db: { schema: "platform" },
        global: { fetch: priceWriterFetch(id) },
      });
    },
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  proxy.close();
  await endSignInUsers();
}
