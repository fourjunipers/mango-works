import type { FilesConfig } from "./config";
import { tokenBinding, unseal } from "./crypto";
import { drive, saysBin, type Drive, type DriveFile } from "./drive";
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
 * A file's answer, with "in the bin?" made true to its folders. Right after
 * a folder goes into the bin, Drive still says "not in the bin" of the files
 * in it, while the folder's own answer is right at once (seen at the sitting
 * of 25 Dec 2026). So before a photo is called ready, the folder and the top
 * folder noted on ITS row are asked too, both at once:
 *
 * - one of them in the bin or gone: the file is in the bin;
 * - one of them silent, or not saying "in the bin?": null, as if Drive had
 *   left it out of the file's own answer, so nothing is judged now;
 * - where the folders lie and what they are called is the shop's business.
 *
 * `silent`: a folder's question was not answered at all.
 */
export async function withItsFolders(
  api: Drive,
  file: DriveFile,
  folderId: string | null,
  rootFolderId: string | null,
): Promise<{ file: DriveFile; silent: boolean }> {
  // In the bin by its own answer, or that was left out: the folders can't change it.
  if (file.trashed !== false) return { file, silent: false };
  if (!folderId || !rootFolderId) return { file: { ...file, trashed: null }, silent: false };
  const answers = await Promise.all([api.get(folderId), api.get(rootFolderId)]);
  if (answers.some((a) => (a.ok ? a.value.trashed === true : a.reason === "not_found")))
    return { file: { ...file, trashed: true }, silent: false };
  if (answers.every((a) => a.ok && a.value.trashed === false)) return { file, silent: false };
  return { file: { ...file, trashed: null }, silent: answers.some((a) => !a.ok && a.reason === "no_answer") };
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
