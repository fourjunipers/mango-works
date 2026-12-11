/**
 * Better Auth answers a server call with Set-Cookie headers; the helper hands
 * them to Next.js's cookie store (a route handler, a server function, the
 * proxy's response). A Server Component cannot set cookies: there the write
 * is skipped, as Supabase's server client does, and the proxy (which runs
 * before every page) is what refreshes the cookie cache.
 */
import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";

export type CookieSetter = (
  name: string,
  value: string,
  options: ReturnType<typeof toCookieOptions>,
) => void;

export function applySetCookies(headers: Headers | null | undefined, set: CookieSetter) {
  if (!headers) return;
  for (const line of headers.getSetCookie()) {
    for (const [name, attributes] of parseSetCookieHeader(line)) {
      try {
        set(name, attributes.value, toCookieOptions(attributes));
      } catch {
        // A Server Component: cookies are read-only there.
      }
    }
  }
}
