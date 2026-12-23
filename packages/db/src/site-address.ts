/**
 * The app's own address from MW_SITE_URL: required, an http or https origin
 * (no path, query or fragment; a trailing slash is allowed). Throws for
 * anything else, unset included.
 *
 * Two readers: sign-in, only when the instance is built (registry.ts, never
 * with the switch off), and the platform's QR stickers (lib/qr.ts), whatever
 * the switch says. This module imports nothing.
 */
export function siteAddress(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.MW_SITE_URL?.trim();
  const refuse = () =>
    new Error(
      "MW_SITE_URL must be the site's own address, an http or https origin such as https://www.example.com",
    );
  if (!value) throw refuse();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw refuse();
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    value.replace(/\/$/, "") !== url.origin
  )
    throw refuse();
  return url.origin;
}
