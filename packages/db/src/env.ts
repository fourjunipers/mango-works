export function supabaseUrl(): string {
  return requireEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );
}

export function supabaseAnonKey(): string {
  return requireEnv(
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}

/**
 * The Neon Data API's REST address (neon-move-plan.md, stage 5 build
 * outline, row 5.1): server-only, so no NEXT_PUBLIC_ name, and read here and
 * nowhere else (ESLint's `mango/data-api-url-only`). As Neon shows it, ending
 * in /rest/v1 (locally the stack's proxy, http://127.0.0.1:<port>/rest/v1).
 * Read only with the switch on (NEXT_PUBLIC_MW_SIGN_IN=better-auth).
 */
export function dataApiUrl(): string {
  const value = requireEnv("MW_DATA_API_URL", process.env.MW_DATA_API_URL);
  if (!/^https?:\/\/[^/?#]+(\/[^?#]*)?\/rest\/v1\/?$/.test(value))
    throw new Error(
      "MW_DATA_API_URL must be the Data API's REST address, ending in /rest/v1",
    );
  return value.replace(/\/$/, "");
}

// NEXT_PUBLIC_ vars must be referenced literally so Next.js can inline them in
// the browser bundle, hence the value is passed in rather than looked up by name.
function requireEnv(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
