import type { FilesConfig } from "./config";
import { tokenBinding, unseal } from "./crypto";
import { drive, type Drive } from "./drive";
import { accessToken, type Fetch } from "./google";

/**
 * From a shop's sealed token to calls on its Drive: opens the token with our
 * keys for that shop, and asks Google for an access token. Nothing is kept
 * beyond the request, and no token leaves this module but inside `api`.
 *
 * It never judges a connection: "revoked" and "blocked" are only reported.
 * Whether the shop is disconnected is the daily check's to say, on its own
 * question to Google (drive-check.ts).
 */
export type DriveSession =
  | { ok: true; api: Drive }
  | { ok: false; reason: "unreadable" | "revoked" | "blocked_by_admin" | "no_answer" };

export async function driveFor(
  config: FilesConfig,
  fetcher: Fetch,
  tenantId: string,
  sealedToken: string,
): Promise<DriveSession> {
  const refreshToken = unseal(config.keys, sealedToken, tokenBinding(tenantId));
  if (refreshToken === null) return { ok: false, reason: "unreadable" };
  const access = await accessToken(config, fetcher, refreshToken);
  if (!access.ok) return { ok: false, reason: access.reason };
  // A new refresh token from Google is taken up by the daily check, which
  // asks again and seals what it gets; the old one stays good until then.
  return { ok: true, api: drive(fetcher, access.accessToken) };
}

/**
 * "The app can still read its own top folder on that connection": the 404
 * rule's other half. Only a plain yes counts.
 */
export async function topFolderReadable(api: Drive, rootFolderId: string | null | undefined): Promise<boolean> {
  if (!rootFolderId) return false;
  const root = await api.get(rootFolderId);
  return root.ok;
}
