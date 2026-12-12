/**
 * The data path's token sources (neon-move-plan.md, stage 5 build outline,
 * row 5.1): what each factory's fetch asks for on every call. Each loads the
 * signer (`../signer`, server-only, which reads the site's key) only when a
 * call is made, so a client made with the switch off, or never used, loads
 * none of it.
 *
 *   anonTokens()           the kept anon token; a retry drops it and signs
 *                          a new one (freshAnonToken())
 *   userTokens(session)    a new user token (authenticated, sub = the
 *                          checked session's id) on every call and retry
 *   serviceTokens()        a new service_role token on every call and retry
 *   platformServerTokens(session)
 *                          a new platform_server token (sub = the checked
 *                          session's id) on every call and retry: the 14
 *                          price-writing functions only (row 5.3)
 */
import type { CheckedSession } from "../auth/checked";
import type { TokenSource } from "./fetch";

const signer = () => import("../signer");

export const anonTokens = (): TokenSource => ({
  token: async () => (await signer()).anonToken(),
  retryToken: async () => (await signer()).freshAnonToken(),
});

export const userTokens = (session: CheckedSession): TokenSource => ({
  token: async () => (await signer()).userToken(session),
  retryToken: async () => (await signer()).userToken(session),
});

/**
 * A staff price-writing call (row 5.3, §8a point 7): a new platform_server
 * token (sub = the checked session's id, 60 s) on every call and retry.
 * Only the price writer (./price-writer.ts) uses it.
 */
export const platformServerTokens = (session: CheckedSession): TokenSource => ({
  token: async () => (await signer()).platformServerToken(session),
  retryToken: async () => (await signer()).platformServerToken(session),
});

export const serviceTokens = (): TokenSource => ({
  token: async () => (await signer()).serviceRoleToken(),
  retryToken: async () => (await signer()).serviceRoleToken(),
});
