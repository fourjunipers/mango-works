/**
 * Secure for the first way's (Supabase) session cookies, decided here for
 * every place that writes them: the server's clients, the proxy, the browser
 * and the clearing at sign-out. @supabase/ssr sets the rest (path "/",
 * SameSite lax). HttpOnly stays off: the browser's own Supabase client (the
 * login forms) writes these cookies and reads them back.
 *
 * The page's protocol is x-forwarded-proto (its first value counts; Next.js
 * fills it in from the connection when the host sent none), else the
 * request's or the page's own. On plain http (a build on this machine) the
 * cookie is set without Secure, because a browser may drop such a cookie.
 * Everything else gets Secure, a protocol nobody could name included: every
 * site is on https, and a cookie wrongly marked costs one sign-in where one
 * wrongly left unmarked would go out over http.
 */
export function secureCookie(page: {
  headers?: Pick<Headers, "get">;
  protocol?: string | null;
}): { secure?: true } {
  const named = (value: string | null | undefined) =>
    value?.split(",", 1)[0].trim().replace(/:$/, "").toLowerCase();
  const protocol = named(page.headers?.get("x-forwarded-proto")) || named(page.protocol);
  return protocol === "http" ? {} : { secure: true };
}
