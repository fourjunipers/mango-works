import type { OAuthProvider as HelperProvider } from "@mango/db/auth/browser";

/** Social sign-in providers staff can use, by the sign-in helper's names. */
export type OAuthProvider = Extract<HelperProvider, "google" | "line">;

const known: Record<string, OAuthProvider> = {
  google: "google",
  line: "line",
};

/**
 * NEXT_PUBLIC_AUTH_PROVIDERS, e.g. "line,google". Only list providers that are
 * configured with the sign-in provider (Supabase Auth), or their buttons fail. Staff see LINE
 * first (SPEC › Tech stack: LINE login matters for Thai staff).
 */
export function enabledProviders(
  value = process.env.NEXT_PUBLIC_AUTH_PROVIDERS,
): OAuthProvider[] {
  const listed = new Set(
    (value ?? "")
      .split(",")
      .map((p) => known[p.trim().toLowerCase()])
      .filter((p): p is OAuthProvider => !!p),
  );
  return (["line", "google"] as const).filter((p) => listed.has(p));
}

/**
 * What the provider is asked for besides the usual. After "Use another
 * account" Google shows its list of accounts; without it, it would sign the
 * same person in again. LINE is asked nothing extra: it has no such list, so
 * changing between two LINE accounts is done in LINE.
 */
export function extraParams(
  provider: OAuthProvider,
  chooseAccount: boolean,
): Record<string, string> | undefined {
  return chooseAccount && provider === "google"
    ? { prompt: "select_account" }
    : undefined;
}
