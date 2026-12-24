import type { FilesConfig } from "./config";
import { seal, sealedWithNewestKey, tokenBinding, unseal } from "./crypto";
import { drive, saysFolders, saysType, type Drive } from "./drive";
import { accessToken, type Fetch } from "./google";

/**
 * The daily check of one shop's connection (the building plan, revision 2,
 * section 4): is the token still good, are the folders there, is the Drive
 * full, and is the token locked with the newest key. It only asks Google and
 * reports; platform's drive_checked() saves the report, and changes nothing
 * if the connection is another one by then.
 *
 * A connection is reported as disconnected only on Google's own word at the
 * token endpoint. Silence, or anything else we can't read, is "no_answer":
 * nothing changes and the check is tried again later.
 */
export const FOLDER_KINDS = ["customer_documents", "vehicle_receipts", "rental_photos"] as const;
export type FolderKind = (typeof FOLDER_KINDS)[number];

/** The names in the shop's Drive. English, the same for every shop. */
export const ROOT_FOLDER_NAME = "Mango Works files";
export const FOLDER_NAMES: Record<FolderKind, string> = {
  customer_documents: "Customer documents",
  vehicle_receipts: "Vehicle receipts",
  rental_photos: "Rental photos",
};

/** What next_drive_check() hands out. */
export type DueConnection = {
  tenant_id: string;
  token: string;
  account_id: string;
  root_folder_id: string | null;
  folder_ids: Partial<Record<FolderKind, string>>;
};

export type CheckReport =
  | {
      outcome: "ok";
      /** Both only when a folder was made. */
      rootFolderId?: string;
      folderIds?: Record<FolderKind, string>;
      /** The token locked again: Google gave a new one, or a newer key. */
      newToken?: string;
      full: boolean;
    }
  | { outcome: "disconnected"; reason: "revoked" | "blocked_by_admin" }
  | { outcome: "no_answer" }
  /** The token does not open with our keys for this shop. Google is not asked. */
  | { outcome: "unreadable" };

const FOLDER = "application/vnd.google-apps.folder";

/**
 * "there", "gone" (deleted, in the bin, not a folder, elsewhere) or null: no
 * answer. An answer that leaves out the type, or the folders it lies in when
 * we ask about those, is no answer: nothing is made anew on it.
 */
async function folderState(api: Drive, id: string, parent?: string): Promise<"there" | "gone" | null> {
  const got = await api.get(id);
  if (!got.ok) return got.reason === "not_found" ? "gone" : null;
  const file = got.value;
  if (!saysType(file) || (parent && !saysFolders(file))) return null;
  if (file.trashed || file.mimeType !== FOLDER) return "gone";
  if (parent && !file.parents.includes(parent)) return "gone";
  return "there";
}

export async function checkConnection(
  config: FilesConfig,
  fetcher: Fetch,
  connection: DueConnection,
): Promise<CheckReport> {
  const binding = tokenBinding(connection.tenant_id);
  const refreshToken = unseal(config.keys, connection.token, binding);
  if (refreshToken === null) return { outcome: "unreadable" };

  const access = await accessToken(config, fetcher, refreshToken);
  if (!access.ok) {
    return access.reason === "no_answer"
      ? { outcome: "no_answer" }
      : { outcome: "disconnected", reason: access.reason };
  }
  const api = drive(fetcher, access.accessToken);
  let made = false;

  let root = connection.root_folder_id;
  let rootIsNew = false;
  if (root) {
    const state = await folderState(api, root);
    if (state === null) return { outcome: "no_answer" };
    if (state === "gone") root = null;
  }
  if (!root) {
    const created = await api.createFolder(ROOT_FOLDER_NAME);
    if (!created.ok) return { outcome: "no_answer" };
    root = created.value;
    rootIsNew = true;
    made = true;
  }

  const folders = {} as Record<FolderKind, string>;
  for (const kind of FOLDER_KINDS) {
    const known = rootIsNew ? undefined : connection.folder_ids?.[kind];
    if (typeof known === "string" && known !== "") {
      const state = await folderState(api, known, root);
      if (state === null) return { outcome: "no_answer" };
      if (state === "there") {
        folders[kind] = known;
        continue;
      }
    }
    const created = await api.createFolder(FOLDER_NAMES[kind], root);
    if (!created.ok) return { outcome: "no_answer" };
    folders[kind] = created.value;
    made = true;
  }

  const full = await api.isFull();
  if (!full.ok) return { outcome: "no_answer" };

  const current = access.newRefreshToken ?? refreshToken;
  const relock = access.newRefreshToken !== undefined || !sealedWithNewestKey(config.keys, connection.token);
  return {
    outcome: "ok",
    ...(made ? { rootFolderId: root, folderIds: folders } : {}),
    ...(relock ? { newToken: seal(config.keys, current, binding) } : {}),
    full: full.value,
  };
}
