import "@/lib/auth/sign-in";

/**
 * Better Auth's own route (neon-move-plan.md §8b.9 row 4.4), at /auth/api:
 * the proxy passes /auth/* straight through (no language prefix, no session
 * check; C4 item 1), and it is clear of /auth/callback, /auth/confirm and
 * /auth/signout, where every sign-in comes back (C4 item 4). Answers 404
 * while the switch is off.
 */
export { GET, POST } from "@mango/db/auth/route";
