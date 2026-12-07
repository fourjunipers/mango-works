import type { OAuthProvider } from "@mango/db/auth/browser";

/** Social sign-in providers the login page offers, by the sign-in helper's names. */
export type { OAuthProvider };

const known: Record<string, OAuthProvider> = {
  google: "google",
  line: "line",
  apple: "apple",
};

/**
 * NEXT_PUBLIC_AUTH_PROVIDERS, e.g. "google,line". Only list providers that are
 * configured with the sign-in provider (Supabase Auth), or their buttons will fail.
 */
export function enabledProviders(
  value = process.env.NEXT_PUBLIC_AUTH_PROVIDERS,
): OAuthProvider[] {
  return (value ?? "")
    .split(",")
    .map((p) => known[p.trim().toLowerCase()])
    .filter((p): p is OAuthProvider => !!p);
}

/** Vendors sign in with LINE or Google; customers see Google first. */
export function providerOrder(
  providers: OAuthProvider[],
  forVendor: boolean,
): OAuthProvider[] {
  const order: OAuthProvider[] = forVendor
    ? ["line", "google"]
    : ["google", "line", "apple"];
  return order.filter((p) => providers.includes(p));
}
