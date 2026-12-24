/**
 * Secure for the first way's (Supabase) session cookies: on a page that came
 * over https, not over plain http (a build on this machine), where a browser
 * may drop such a cookie. @supabase/ssr sets the rest (path "/", SameSite
 * lax). HttpOnly stays off: the browser's own Supabase client (the login
 * forms) writes these cookies and reads them back.
 *
 * `proto` is x-forwarded-proto (its first value counts), "https" or "https:".
 */
export const secureCookie = (proto: string | null | undefined): { secure?: true } =>
  proto?.split(",", 1)[0].trim().replace(/:$/, "") === "https" ? { secure: true } : {};
