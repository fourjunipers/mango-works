/**
 * Runs once when the server starts. The sign-in brand (lib/auth/sign-in.ts)
 * is registered before any request (Neon step 4.4); with the switch off this
 * loads nothing of Better Auth.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./lib/auth/sign-in");
}
