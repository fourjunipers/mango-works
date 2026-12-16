/**
 * Which photo paths the storage module may delete (issue #157). Pure: no
 * client, no key. The caller names the folder (the shop it took from the
 * session and the database, the model it read under that shop, the catalog
 * entry); a path is deletable only if it is exactly that folder and one file
 * name of the form the photo picker writes. Anything else, however close,
 * is refused: one exact form, never a loose match (PR 188's lesson).
 *
 * The database's photo CHECK (`public.check_shop_links()`) already keeps
 * every path a row holds inside that row's own folder (`<shop_id>/` for a
 * shop, `<shop_id>/<model_id>/` for a model). This is the second check, in
 * front of the service-role key.
 */

export type PhotoScope =
  | { bucket: "shop-photos"; shopId: string }
  | { bucket: "model-photos"; shopId: string; modelId: string }
  | { bucket: "catalog-photos"; entryId: string };

/** One shop's whole folder in a vendor photo bucket (deleting a shop). */
export type PhotoFolderScope = {
  bucket: "shop-photos" | "model-photos";
  shopId: string;
};

/** A UUID as Postgres and `crypto.randomUUID()` print it: lower case. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `<uuid>.webp` or `<uuid>.jpg`: what components/photo-picker.tsx writes. */
const PICKER_FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg)$/;

const isUuid = (v: unknown): v is string =>
  typeof v === "string" && UUID.test(v);

/** The scope's folder with its trailing slash, or null if the scope is not one. */
export function photoFolder(scope: PhotoScope): string | null {
  switch (scope?.bucket) {
    case "shop-photos":
      return isUuid(scope.shopId) ? `${scope.shopId}/` : null;
    case "model-photos":
      return isUuid(scope.shopId) && isUuid(scope.modelId)
        ? `${scope.shopId}/${scope.modelId}/`
        : null;
    case "catalog-photos":
      return isUuid(scope.entryId) ? `${scope.entryId}/` : null;
    default:
      return null;
  }
}

/** True only for exactly `<folder><uuid>.(webp|jpg)`. */
export function isPhotoInScope(scope: PhotoScope, path: unknown): boolean {
  const folder = photoFolder(scope);
  if (folder === null || typeof path !== "string") return false;
  if (!path.startsWith(folder)) return false;
  return PICKER_FILE.test(path.slice(folder.length));
}

/** `<shop_id>/` for a whole-folder delete, or null. */
export function shopFolder(scope: PhotoFolderScope): string | null {
  if (scope?.bucket !== "shop-photos" && scope?.bucket !== "model-photos")
    return null;
  return isUuid(scope.shopId) ? `${scope.shopId}/` : null;
}

/** How many folders deep a whole-folder delete walks below the shop's. */
export const MAX_FOLDER_DEPTH = 8;

/**
 * A path Storage listed under `root`: inside it, every segment a plain name
 * (not empty, `.` or `..`, no backslash or control character). A browser
 * upload may have named a file anything inside its shop's folder (the insert
 * policy checks the first folder only), so a whole-folder delete takes any
 * such name, but never one outside the folder.
 */
export function isListedInFolder(root: string, path: unknown): boolean {
  if (typeof path !== "string" || !path.startsWith(root)) return false;
  const segments = path.slice(root.length).split("/");
  return (
    segments.length <= MAX_FOLDER_DEPTH + 1 &&
    segments.every(
      (s) =>
        s !== "" &&
        s !== "." &&
        s !== ".." &&
        // eslint-disable-next-line no-control-regex -- refusing control characters is the point
        !/[\\\u0000-\u001f\u007f]/.test(s),
    )
  );
}
