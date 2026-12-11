import "@/lib/auth/sign-in";

/**
 * Better Auth's own route (neon-move-plan.md §8b.9 row 4.3), at /auth/api:
 * under the proxy's `auth` public path, so a signed-out visitor's sign-in
 * request is not sent to /login (C4 item 1). Answers 404 while the switch
 * is off.
 */
export { GET, POST } from "@mango/db/auth/route";
