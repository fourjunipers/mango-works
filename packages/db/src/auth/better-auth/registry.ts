/**
 * Each app registers its brand once (configureSignIn, from @mango/db/auth/
 * setup, kept in brand-registry.ts); the helper builds the app's instance
 * from it on first use, only when the switch is on. Kept on globalThis,
 * because Next.js bundles the proxy, the route handlers and the pages
 * separately, and each bundle has its own copy of this module.
 *
 * The server's variables (none has a NEXT_PUBLIC_ name; each site has its
 * own values):
 *   MW_BETTER_AUTH_SECRET        signs this app's session cookies (one per
 *                                app, so the two brands' cookies are
 *                                separate); at least 32 characters
 *   MW_BETTER_AUTH_DATABASE_URL  Better Auth's database address, as
 *                                better_auth_login (Neon: the pooled one)
 *   MW_SITE_URL                  the app's own address, an http or https
 *                                origin (brand.ts, siteAddress): links in
 *                                emails and the one trusted origin. Read only
 *                                here, so only with the switch on (step 4.4,
 *                                carried fix c)
 *   MW_SIGN_IN_EMAIL, RESEND_API_KEY   mail.ts
 *   MW_GOOGLE_CLIENT_ID, MW_GOOGLE_CLIENT_SECRET,
 *   MW_LINE_CHANNEL_ID, MW_LINE_CHANNEL_SECRET   providers.ts (step 4.5):
 *                                each provider offered when both of its
 *                                variables are set; one of a pair alone
 *                                refuses the build
 *
 * Both pools carry an "error" listener (step 4.4, carried fix a): a pool
 * emits "error" when an idle connection is dropped by the server (Neon ends
 * idle connections), and with no listener Node ends the process. The pool
 * itself drops that client; the next query gets a new one.
 */
import { Pool } from "pg";
import { checkBrand, siteAddress } from "./brand";
import { resetBrandForTests, takeBrand } from "./brand-registry";
import { createInstance, type BetterAuthInstance } from "./instance";
import { chooseTransport } from "./mail";
import { providerSecrets } from "./providers";

type Pools = { pool: Pool; checkPool: Pool };
type Registry = { instance?: BetterAuthInstance; pools?: Pools };

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "unknown";
};

/** A pool whose idle-connection errors are logged (code only), never thrown. */
function signInPool(connectionString: string, max: number, name: string): Pool {
  const pool = new Pool({ connectionString, max });
  pool.on("error", (error) =>
    console.error(`sign-in: ${name} pool lost an idle connection (${codeOf(error)})`),
  );
  return pool;
}

const global = globalThis as typeof globalThis & {
  __mwSignIn?: Registry;
};

const registry = (): Registry => (global.__mwSignIn ??= {});

/** The app's instance, built on first use. */
export function betterAuthInstance(
  env: NodeJS.ProcessEnv = process.env,
): BetterAuthInstance {
  const r = registry();
  if (r.instance) return r.instance;
  const brand = takeBrand();
  if (!brand)
    throw new Error(
      "Sign-in is set to Better Auth but this app has not called configureSignIn (@mango/db/auth/setup)",
    );
  const secret = env.MW_BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("MW_BETTER_AUTH_SECRET is missing or shorter than 32 characters");
  const url = env.MW_BETTER_AUTH_DATABASE_URL;
  if (!url) throw new Error("MW_BETTER_AUTH_DATABASE_URL is missing");
  const baseURL = siteAddress(env);
  const providers = providerSecrets(env);
  // The whole brand (the sender too) before any pool is opened.
  checkBrand({ ...brand, baseURL });
  const pools = {
    pool: signInPool(url, 5, "Better Auth"),
    checkPool: signInPool(url, 2, "check"),
  };
  r.instance = createInstance(
    { ...brand, baseURL },
    { ...pools, secret, mail: chooseTransport(env).transport, providers },
  );
  r.pools = pools;
  return r.instance;
}

/**
 * The instance's pools (better_auth_login), or null before it is built: the
 * small check pool serves the helper's own calls (syncAdminRole).
 */
export function signInPools(): Pools | null {
  return registry().pools ?? null;
}

/** Tests only: use an instance built by the test (createInstance), and its pools. */
export function useInstanceForTests(instance: BetterAuthInstance, pools?: Pools): void {
  registry().instance = instance;
  registry().pools = pools;
}

/** Tests only: forget the brand and the instance. */
export function resetSignInForTests(): void {
  global.__mwSignIn = {};
  resetBrandForTests();
}

/** Tests only: close the pools of an instance this registry built. */
export async function endSignInPoolsForTests(): Promise<void> {
  const pools = registry().pools;
  registry().pools = undefined;
  await pools?.pool.end();
  await pools?.checkPool.end();
}
