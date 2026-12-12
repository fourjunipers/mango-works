import "server-only";
import type { CheckedSession } from "../auth/checked";
import { createSigner, type Signer } from "./core";
import { readSigningKey } from "./keys";

/**
 * `@mango/db/signer`: the site's signer (neon-move-plan.md §8b.1). Signs with
 * the key in MW_JWT_PRIVATE_KEY, read once, on first use. Four functions, the
 * fresh anon token and the kid; nothing that signs arbitrary claims.
 *
 * Called by the data path's token sources (../data-api/tokens.ts, step 5.1),
 * with the switch on: the user token on each call from getSessionUser()'s
 * checked session (server.ts, platform-server.ts), service_role in
 * createAdminClient() (and so bookOnline()), anon for signed-out reads, and
 * freshAnonToken() for a retry. platform_server for the 14 price-writing
 * calls comes with step 5.3. A missing or broken key throws at first use,
 * with a message that never repeats the variable's value.
 */

let signer: Signer | null = null;

function site(): Signer {
  if (signer) return signer;
  const key = readSigningKey();
  if (key.state === "absent")
    throw new Error("signer: MW_JWT_PRIVATE_KEY is not set");
  if (key.state === "invalid")
    throw new Error(
      "signer: MW_JWT_PRIVATE_KEY is not a valid P-256 private JWK with a kid",
    );
  signer = createSigner(key.key);
  return signer;
}

/** A signed-in user's token: role authenticated, sub the user's id, 60 s. */
export const userToken = (session: CheckedSession) => site().userToken(session);

/** A staff price-writing call's token: role platform_server, sub the staff member's id, 60 s. */
export const platformServerToken = (session: CheckedSession) =>
  site().platformServerToken(session);

/** Service code's token: role service_role, 60 s. */
export const serviceRoleToken = () => site().serviceRoleToken();

/** The signed-out token: role anon, 10 minutes, kept and signed again a minute early. */
export const anonToken = () => site().anonToken();

/**
 * A new signed-out token (anon, 10 minutes), kept in place of the old one:
 * for the data path's retry, which never sends the kept token again. Takes
 * no argument: role and life are the signer's constants.
 */
export const freshAnonToken = (): string => site().freshAnonToken();

/** The kid this site signs with (public; a rotation reads it, §8b.6). */
export const signingKid = () => site().kid;
