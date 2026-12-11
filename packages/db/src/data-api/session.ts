/**
 * The Neon side of the two signed-in server factories (server.ts,
 * platform-server.ts): the user token, signed on every call from
 * getSessionUser()'s checked session, or the anon token when there is no
 * session. No cookies are set here: the sign-in helper reads the session.
 * Loaded by those factories only with the switch on.
 */
import { getSessionUser } from "../auth/server";
import { dataApiClient, dataApiPlatformClient } from "./client";
import { anonTokens, userTokens } from "./tokens";

async function sessionTokens() {
  const session = await getSessionUser();
  return session ? userTokens(session) : anonTokens();
}

export async function sessionClient() {
  return dataApiClient(await sessionTokens());
}

export async function sessionPlatformClient() {
  return dataApiPlatformClient(await sessionTokens());
}
