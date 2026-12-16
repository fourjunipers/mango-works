/**
 * Walks a Storage folder, folder by folder and page by page, and answers
 * every file under it (issue #157). Read-only, and given its client: the
 * storage module passes its service-role one (deletePhotoFolder()), the
 * read-only orphan script (scripts/photo-orphans) its own. No key here.
 */

/** What a Storage bucket's list() offers, as much as this needs. */
export type Lister = {
  from(bucket: string): {
    list(
      path?: string,
      options?: {
        limit?: number;
        offset?: number;
        sortBy?: { column?: string; order?: string };
      },
    ): PromiseLike<{
      data:
        | { name: string; id: string | null; created_at?: string | null }[]
        | null;
      error: unknown;
    }>;
  };
};

export type ListedFile = { path: string; createdAt: string | null };

export const LIST_PAGE = 100;

/**
 * Every file under `prefix` ("" for the whole bucket), or null when the
 * folder can't be listed in full: a list() that fails or answers something
 * else, a folder deeper than `maxDepth` below `prefix`, more than `maxFiles`.
 */
export async function listFiles(
  storage: Lister,
  bucket: string,
  prefix: string,
  limits: { maxDepth: number; maxFiles: number },
): Promise<ListedFile[] | null> {
  const files: ListedFile[] = [];
  const folders: { prefix: string; depth: number }[] = [{ prefix, depth: 0 }];
  while (folders.length > 0) {
    const folder = folders.pop()!;
    for (let offset = 0; ; offset += LIST_PAGE) {
      let page: {
        name: string;
        id: string | null;
        created_at?: string | null;
      }[];
      try {
        const { data, error } = await storage.from(bucket).list(folder.prefix, {
          limit: LIST_PAGE,
          offset,
          sortBy: { column: "name", order: "asc" },
        });
        if (error || !Array.isArray(data)) return null;
        page = data;
      } catch {
        return null;
      }
      for (const e of page) {
        if (typeof e?.name !== "string" || e.name === "") return null;
        const path =
          folder.prefix === "" ? e.name : `${folder.prefix}/${e.name}`;
        if (e.id === null) {
          if (folder.depth >= limits.maxDepth) return null;
          folders.push({ prefix: path, depth: folder.depth + 1 });
        } else {
          files.push({ path, createdAt: e.created_at ?? null });
          if (files.length > limits.maxFiles) return null;
        }
      }
      if (page.length < LIST_PAGE) break;
    }
  }
  return files;
}
