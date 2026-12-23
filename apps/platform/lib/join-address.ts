/**
 * The one place that reads an invitation's token from the address, and the
 * one that takes it out. It stands after the #, which a browser sends to
 * nobody, and never in the path or the query.
 */

/** What stands after the #, or null. Whether it is a token, the server says. */
export function tokenInAddress(address: { hash: string }): string | null {
  return address.hash.replace(/^#/, "") || null;
}

/**
 * Rewrites this entry of the tab's history. Only once the token is kept:
 * until then the address holds the only copy. And only after a server action
 * has answered: Next.js writes the whole address back as it starts, and from
 * then on follows this call.
 */
export function clearTokenFromAddress(path: string) {
  window.history.replaceState(null, "", path);
}
