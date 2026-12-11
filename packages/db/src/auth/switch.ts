/**
 * The one switch that chooses the sign-in provider behind the helper
 * (neon-move-plan.md §8b.9 row 4.3): Supabase Auth (today) or Better Auth.
 *
 * It is read on the server and in the browser alike, because the login forms
 * call the helper's browser entry: both sides must agree. So it is one
 * `NEXT_PUBLIC_` variable, set in the site's environment (never by a
 * visitor) and inlined at build time into both bundles, so a deploy always
 * has one answer on both sides. It is not a secret.
 *
 *   NEXT_PUBLIC_MW_SIGN_IN   unset or "supabase": Supabase (today's
 *                            behaviour exactly; nothing of Better Auth is
 *                            loaded, no pool is opened, none of its
 *                            variables is read)
 *                            "better-auth": Better Auth
 *
 * Any other value is refused (thrown), never read as either.
 */

export type SignInProvider = "supabase" | "better-auth";

/** Where each app mounts Better Auth's route (app/auth/api/[...all]). */
export const SIGN_IN_BASE_PATH = "/auth/api";

export function signInProvider(
  // Referenced literally, so Next.js inlines it in the browser bundle.
  value: string | undefined = process.env.NEXT_PUBLIC_MW_SIGN_IN,
): SignInProvider {
  if (value === undefined || value === "" || value === "supabase")
    return "supabase";
  if (value === "better-auth") return "better-auth";
  throw new Error(
    'NEXT_PUBLIC_MW_SIGN_IN must be unset, "supabase" or "better-auth"',
  );
}

export const onBetterAuth = () => signInProvider() === "better-auth";
