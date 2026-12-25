/**
 * Users on the new stack made by our own Better Auth instance (step 4.6):
 * the configuration in src/auth/better-auth/instance.ts, connected as
 * better_auth_login to the stack's database, never GoTrue and never the
 * stand-in (test-setup/users-stand-in.sql). Each user signs in once, so the
 * session insert's trigger (platform_private.link_session(), D3) links them
 * to platform.users and the profile, as in production.
 *
 *   no password  an email-link sign-up, followed: the user, verified, and a
 *                session (no password hashing, so it is quick)
 *   a password   an account that brings its password (password-user.ts),
 *                then a password sign-in: a user who can sign in to the app
 *                with that password (the seed's demo users)
 *
 * Test code only (the booking boundary test): it reads the stack's address
 * and better_auth_login's local password. Mail is kept here and never sent.
 */
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";
import { createInstance, type BetterAuthInstance } from "../src/auth/better-auth/instance.ts";
import type { MailTransport } from "../src/auth/better-auth/mail.ts";
import { addPasswordUser } from "./password-user.ts";
import { memberToken, newStack, priceWriterFetch, withStackDb } from "./stack.mts";

/** The test instance's own origin: links in its (kept) mail point here. */
const BASE = "http://test-users.localhost";
/** Each call from an address of its own: the limits on tries count by it (tries.ts). */
const headers = () =>
  new Headers({ origin: BASE, "x-nf-client-connection-ip": `10.${byte()}.${byte()}.${byte()}` });
const byte = () => Math.floor(Math.random() * 256);

type Made = {
  instance: BetterAuthInstance;
  pools: pg.Pool[];
  /** The last link mailed to each address. */
  links: Map<string, string>;
};

const made = new Map<string, Made>();

/** better_auth_login's address on the stack (its local password). */
function loginAddress(env: NodeJS.ProcessEnv): string {
  const u = new URL(newStack(env).dbUrl);
  u.username = "better_auth_login";
  u.password = env.MW_STACK_BETTER_AUTH_PASSWORD ?? "better-auth-local";
  return u.toString();
}

function instanceFor(env: NodeJS.ProcessEnv): Made {
  const key = newStack(env).dbUrl;
  const found = made.get(key);
  if (found) return found;
  const links = new Map<string, string>();
  const mail: MailTransport = {
    async send(message, url) {
      links.set(message.to.toLowerCase(), url);
    },
  };
  // Small pools that let the process end when idle.
  const pool = () =>
    new pg.Pool({
      connectionString: loginAddress(env),
      max: 3,
      idleTimeoutMillis: 1_000,
      allowExitOnIdle: true,
    });
  const pools = [pool(), pool()];
  for (const p of pools) p.on("error", () => undefined);
  const instance = createInstance(
    {
      appName: "Test users",
      baseURL: BASE,
      cookiePrefix: "mw-test-users",
      from: "Test users <test-users@example.test>",
      emails: {
        verifyAddress: ({ url }) => ({ subject: "Verify", text: url, html: url }),
        signInLink: ({ url }) => ({ subject: "Sign in", text: url, html: url }),
      },
    },
    { pool: pools[0], checkPool: pools[1], secret: randomBytes(32).toString("hex"), mail },
  );
  const entry = { instance, pools, links };
  made.set(key, entry);
  return entry;
}

function linkTo(m: Made, email: string): URL {
  const url = m.links.get(email.toLowerCase());
  if (!url) throw new Error(`No sign-in mail was kept for ${email}`);
  m.links.delete(email.toLowerCase());
  return new URL(url);
}

/** Better Auth's id for an address, or null. */
export async function signInUserId(
  email: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const { rows } = await withStackDb(
    (c) => c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [email.toLowerCase()]),
    env,
  );
  return rows[0]?.id ?? null;
}

/** Every Better Auth user on the stack, by (lower-cased) email. */
export async function signInUsersByEmail(
  env: NodeJS.ProcessEnv = process.env,
): Promise<Map<string, string>> {
  const { rows } = await withStackDb(
    (c) => c.query<{ id: string; email: string }>(`select id, email from better_auth."user"`),
    env,
  );
  return new Map(rows.map((r) => [r.email, r.id]));
}

/**
 * A password sign-in through Better Auth (its route's own checks: verified,
 * not disabled); the user's id. Throws when it is refused.
 */
export async function signInWithPassword(
  email: string,
  password: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const m = instanceFor(env);
  const answer = await m.instance.api.signInEmail({
    body: { email: email.toLowerCase(), password },
    headers: headers(),
  });
  if (!answer.user?.id) throw new Error(`Better Auth refused the sign-in of ${email}`);
  return answer.user.id;
}

/**
 * A new user made through Better Auth, signed in once, and linked: their id
 * (Better Auth's, which is ours). Throws if the link did not make their row.
 */
export async function createSignInUser(
  input: { email: string; name: string; password?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const m = instanceFor(env);
  const email = input.email.toLowerCase();
  let id: string | undefined;
  if (input.password === undefined) {
    await m.instance.api.signInMagicLink({
      body: { email, name: input.name, callbackURL: `${BASE}/auth/confirm` },
      headers: headers(),
    });
    const token = linkTo(m, email).searchParams.get("token");
    if (!token) throw new Error(`The sign-in link for ${email} has no token`);
    const answer = (await m.instance.api.magicLinkVerify({ query: { token }, headers: headers() })) as {
      user?: { id: string };
    };
    id = answer.user?.id;
  } else {
    await addPasswordUser({ email, password: input.password, name: input.name }, env);
    const answer = await m.instance.api.signInEmail({
      body: { email, password: input.password },
      headers: headers(),
    });
    id = answer.user?.id;
  }
  if (!id) throw new Error(`Better Auth made no user for ${email}`);
  const { rows } = await withStackDb(
    (c) => c.query("select 1 from platform.users where id = $1", [id]),
    env,
  );
  if (!rows.length) throw new Error(`${email} signed in but has no row in platform.users`);
  return id;
}

/**
 * An existing Better Auth user's password and name set again (the seed's
 * re-run), through Better Auth's own hashing; then a sign-in, so the link
 * carries anything that changed.
 */
export async function resetSignInUser(
  id: string,
  input: { email: string; name: string; password: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const m = instanceFor(env);
  const ctx = await m.instance.$context;
  await ctx.internalAdapter.updateUser(id, { name: input.name });
  const hash = await ctx.password.hash(input.password);
  const accounts = await ctx.internalAdapter.findAccounts(id);
  if (accounts.some((a) => a.providerId === "credential"))
    await ctx.internalAdapter.updatePassword(id, hash);
  else
    await ctx.internalAdapter.linkAccount({
      userId: id,
      providerId: "credential",
      accountId: id,
      password: hash,
    });
  await m.instance.api.signInEmail({
    body: { email: input.email.toLowerCase(), password: input.password },
    headers: headers(),
  });
}

/**
 * Removes a Better Auth test user (cleanup only; the app never deletes a
 * user, D4): our wipe (platform_private.wipe_user(), which deletes Better
 * Auth's user, accounts and sessions), then our row and, by its keys, the
 * profile, in one transaction. A user with history keeps the wiped,
 * disabled row, as the wipe leaves it. Answers the database's error, or null.
 */
export async function removeSignInUser(
  id: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ message: string; code?: string } | null> {
  try {
    await withStackDb(async (c) => {
      await c.query("begin");
      try {
        await c.query("set local lock_timeout = '5s'");
        await c.query("select platform_private.wipe_user($1)", [id]);
        await c.query("savepoint keep");
        try {
          await c.query("delete from platform.users where id = $1", [id]);
        } catch (error) {
          // History (a key that is "no action") keeps the wiped row.
          if ((error as { code?: string }).code !== "23503") throw error;
          await c.query("rollback to savepoint keep");
        }
        await c.query("commit");
      } catch (error) {
        await c.query("rollback").catch(() => undefined);
        throw error;
      }
    }, env);
    return null;
  } catch (error) {
    const e = error as { message: string; code?: string };
    return { message: e.message, code: e.code };
  }
}

/** Closes the pools this module opened (a script's end; tests need not). */
export async function endSignInUsers(): Promise<void> {
  const all = [...made.values()];
  made.clear();
  for (const m of all) for (const p of m.pools) await p.end().catch(() => undefined);
}

/**
 * A client acting as a signed-in member on the platform schema, through the
 * stack's API (the proxy, NEXT_PUBLIC_SUPABASE_URL as newStackEnv() sets
 * it): the signer's token for the user, and a platform_server token for the
 * 14 price-writing functions (priceWriterFetch), as the platform's server
 * signs them. For the seed's driver; the database tests have their own.
 */
export function memberClient(userId: string, env: NodeJS.ProcessEnv = process.env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set (newStackEnv())");
  return createClient(url, memberToken(userId, env), {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: "platform" },
    global: { fetch: priceWriterFetch(userId, env) },
  });
}
