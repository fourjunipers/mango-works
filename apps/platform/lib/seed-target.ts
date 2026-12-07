/**
 * Which database a script that writes demo data may point at. Pure: it runs
 * before any client is created.
 *
 * Without `staging`, only a local server is accepted. With it, only the
 * staging project, by its exact host name (never a text search, so
 * `<ref>.supabase.co.example.com` is refused).
 */

export const STAGING_REF = "qafhmdxsodeqkeznafaq";
export const LIVE_REF = "mfaqydyoweerlqsgwnay";

export type SeedTarget = { ok: true } | { ok: false; message: string };

export function checkSeedTarget(url: string, staging: boolean): SeedTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, message: "the Supabase address isn't a valid URL" };
  }
  const host = parsed.hostname;
  const local =
    parsed.protocol === "http:" && (host === "127.0.0.1" || host === "localhost");

  if (!staging) {
    return local
      ? { ok: true }
      : {
          ok: false,
          message: `NEXT_PUBLIC_SUPABASE_URL isn't local Supabase (${host}); use seed:staging`,
        };
  }
  if (host === `${LIVE_REF}.supabase.co`)
    return {
      ok: false,
      message: "STAGING_SUPABASE_URL names the live project; refusing",
    };
  if (local)
    return {
      ok: false,
      message: `STAGING_SUPABASE_URL points at a local server (${host})`,
    };
  if (
    parsed.protocol === "https:" &&
    !parsed.username &&
    !parsed.password &&
    host === `${STAGING_REF}.supabase.co`
  )
    return { ok: true };
  return {
    ok: false,
    message: `STAGING_SUPABASE_URL isn't the staging project (${host}); expected ${STAGING_REF}.supabase.co`,
  };
}
