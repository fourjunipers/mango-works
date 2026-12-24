import type { FilesConfig } from "./config";
import { tokenBinding, unseal } from "./crypto";
import { drive, saysBin, type Drive } from "./drive";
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
 * The 404 rule's other half. Drive said 404 for a file; that is believed
 * only if the top folder THIS FILE was sent under (noted on its row) answers
 * now, asked after the 404 and never remembered from earlier in the run. A
 * shop whose owner removed the app's access and gave it again has a new top
 * folder that answers, while Google may say 404 for every file of before:
 * those are all still in the Drive.
 *
 * - readable: that folder answered. The 404 is true.
 * - gone: that folder answers 404 too. Nothing can be said about the file.
 * - unknown: silence, a refusal or an answer that isn't whole. Nothing can be said now.
 */
export type TopFolder = "readable" | "gone" | "unknown";

export async function askTopFolder(api: Drive, rootFolderId: string | null | undefined): Promise<TopFolder> {
  if (!rootFolderId) return "unknown";
  const root = await api.get(rootFolderId);
  if (root.ok) return saysBin(root.value) ? "readable" : "unknown";
  return root.reason === "not_found" ? "gone" : "unknown";
}

/**
 * What finish_delete() is told after Drive answered 404 to a removal. The
 * database compares the folder named here with the row's own, so a folder of
 * today never stands in for the one the file was sent under.
 */
export async function afterRemoval404(api: Drive, rootFolderId: string | null | undefined) {
  const top = await askTopFolder(api, rootFolderId);
  if (top === "readable") return { p_outcome: "not_found", p_readable_root: rootFolderId } as const;
  return { p_outcome: "still_there", p_problem: top === "gone" ? "top_folder_gone" : "folder_unreadable" } as const;
}
