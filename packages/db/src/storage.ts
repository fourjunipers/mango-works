import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { Database } from "./database.types";
import { supabaseAnonKey, supabaseUrl } from "./env";
import {
  isListedInFolder,
  isPhotoInScope,
  MAX_FOLDER_DEPTH,
  shopFolder,
  type PhotoFolderScope,
  type PhotoScope,
} from "./storage-paths";

/**
 * Supabase Storage for the server, whatever the switch says
 * (neon-move-plan.md, stage 5 build outline, row 5.1). `.storage` is not on
 * the Neon side: a Neon-side client's fetch refuses every address outside
 * the Data API's. So the marketplace's server files that remove or list
 * photos take their storage client from here, and it always uses Supabase,
 * until stage 6's file-storage module replaces it. No site turns the switch
 * on before stage 8, and stage 8 needs stage 6.
 *
 * The two clients are made as today's server.ts and admin.ts make theirs
 * with the switch off. Only `.storage` is handed out: the database goes
 * through the factories. The browser's uploads (components/photo-picker.tsx)
 * use @mango/db/client, which has no Neon side (K3).
 */

/** Storage as the signed-in user (anon key and the session's cookies, RLS). */
export async function createStorageClient() {
  const cookieStore = await cookies();
  return createServerClient<Database>(supabaseUrl(), supabaseAnonKey(), {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // Safe to ignore: proxy.ts refreshes the session on every request.
        }
      },
    },
  }).storage;
}

/** Storage with the service-role key: admin pages only, after the admin check. */
export function createAdminStorageClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key)
    throw new Error("Missing environment variable SUPABASE_SERVICE_ROLE_KEY");
  return createClient<Database>(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).storage;
}

// Photo deletes (issue #157) ------------------------------------------------
//
// The vendor's own token can't delete: storage.objects has insert and delete
// policies but no select one, so Storage's remove() finds nothing, deletes
// nothing and answers [] with no error. The server deletes with the
// service-role key instead, after two checks: the caller's own (the shop
// from the session and the database, the model read under that shop) and
// this module's (every path exactly in the folder the caller names,
// storage-paths.ts). Neon stage 6 keeps these two functions and their
// checks, and moves what is behind them to R2.
//
// Every answer is checked. A file remove() does not answer for is looked
// for by its exact name in its folder (list(), with the service role): gone
// counts as deleted, so a save sent twice works; there, or Storage unable to
// say, counts as kept. list() rather than exists(): exists() is a HEAD, with
// no body, and reads any 400 as "not found", so an answer that is not "not
// found" could pass as a delete; list() answers rows or a readable error.

export type { PhotoFolderScope, PhotoScope } from "./storage-paths";

/** `kept`: the paths that may still be stored, every one asked about if unsure. */
export type PhotoDeleteResult = { ok: true } | { ok: false; kept: string[] };

type Storage = ReturnType<typeof createAdminStorageClient>;

/** Storage takes up to 1,000 paths a call; we send fewer. */
const REMOVE_BATCH = 100;
const LIST_PAGE = 100;
/** A shop's folder with more files than this is not deleted (it fails). */
const MAX_FOLDER_FILES = 10_000;

/**
 * Deletes photos in the folder `scope` names, with the service-role key.
 * Every path must be exactly `<folder><uuid>.(webp|jpg)`; one that is not
 * refuses the whole call, with nothing sent. `{ ok: true }` only when no
 * path is still stored.
 */
export async function deletePhotos(
  scope: PhotoScope,
  paths: readonly string[],
): Promise<PhotoDeleteResult> {
  const wanted = [...new Set(paths)];
  if (wanted.length === 0) return { ok: true };
  if (!wanted.every((p) => isPhotoInScope(scope, p))) {
    report(scope?.bucket, wanted.length, "out_of_scope");
    return { ok: false, kept: wanted };
  }
  return removeAndConfirm(createAdminStorageClient(), scope.bucket, wanted);
}

/**
 * Deletes every file in one shop's folder of a vendor photo bucket (an admin
 * deleting a shop that isn't live), folder by folder and page by page, then
 * lists the folder again. `{ ok: true }` only when it is empty. A listing
 * that fails, goes deeper than MAX_FOLDER_DEPTH or holds more than
 * MAX_FOLDER_FILES deletes nothing.
 */
export async function deletePhotoFolder(
  scope: PhotoFolderScope,
): Promise<PhotoDeleteResult> {
  const root = shopFolder(scope);
  if (root === null) {
    report(scope?.bucket, 0, "out_of_scope");
    return { ok: false, kept: [] };
  }
  const storage = createAdminStorageClient();
  const listed = await listFolder(storage, scope.bucket, root);
  if (listed === null) {
    report(scope.bucket, 0, "list_failed");
    return { ok: false, kept: [root] };
  }
  if (!listed.every((p) => isListedInFolder(root, p))) {
    report(scope.bucket, listed.length, "out_of_scope");
    return { ok: false, kept: listed };
  }
  if (listed.length > 0) {
    const removed = await removeAndConfirm(storage, scope.bucket, listed);
    if (!removed.ok) return removed;
  }
  const left = await listFolder(storage, scope.bucket, root);
  if (left === null || left.length > 0) {
    report(scope.bucket, left?.length ?? 0, "still_stored");
    return { ok: false, kept: left ?? [root] };
  }
  return { ok: true };
}

async function removeAndConfirm(
  storage: Storage,
  bucket: string,
  paths: string[],
): Promise<PhotoDeleteResult> {
  const confirmed = new Set<string>();
  let status: number | undefined;
  for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
    const batch = paths.slice(i, i + REMOVE_BATCH);
    try {
      const { data, error } = await storage.from(bucket).remove(batch);
      if (error) status ??= statusOf(error);
      for (const o of Array.isArray(data) ? data : [])
        if (typeof o?.name === "string" && batch.includes(o.name))
          confirmed.add(o.name);
    } catch (e) {
      status ??= statusOf(e);
    }
  }
  const kept: string[] = [];
  for (const p of paths) {
    if (confirmed.has(p)) continue;
    if ((await isStored(storage, bucket, p)) !== false) kept.push(p);
  }
  if (kept.length === 0) return { ok: true };
  report(bucket, kept.length, "still_stored", status);
  return { ok: false, kept };
}

/** false only when Storage lists the folder and the exact name is not in it. */
async function isStored(
  storage: Storage,
  bucket: string,
  path: string,
): Promise<boolean | "unknown"> {
  const cut = path.lastIndexOf("/");
  const folder = path.slice(0, cut);
  const name = path.slice(cut + 1);
  try {
    const { data, error } = await storage
      .from(bucket)
      .list(folder, { limit: LIST_PAGE, search: name });
    if (error || !Array.isArray(data)) return "unknown";
    return data.some((e) => e?.name === name);
  } catch {
    return "unknown";
  }
}

/** Every file under `root`, or null if the folder can't be listed in full. */
async function listFolder(
  storage: Storage,
  bucket: string,
  root: string,
): Promise<string[] | null> {
  const files: string[] = [];
  const folders: { prefix: string; depth: number }[] = [
    { prefix: root.slice(0, -1), depth: 0 },
  ];
  while (folders.length > 0) {
    const { prefix, depth } = folders.pop()!;
    for (let offset = 0; ; offset += LIST_PAGE) {
      let page: { name: string; id: string | null }[];
      try {
        const { data, error } = await storage.from(bucket).list(prefix, {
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
        if (typeof e?.name !== "string") return null;
        const path = `${prefix}/${e.name}`;
        if (e.id === null) {
          if (depth >= MAX_FOLDER_DEPTH) return null;
          folders.push({ prefix: path, depth: depth + 1 });
        } else {
          files.push(path);
          if (files.length > MAX_FOLDER_FILES) return null;
        }
      }
      if (page.length < LIST_PAGE) break;
    }
  }
  return files;
}

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown; statusCode?: unknown } | null) ?? {};
  const n = Number(s.status ?? s.statusCode);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * One line for the server's log: the bucket, how many paths, why, and
 * Storage's status if any. Never a path's owner, a header, an error's text
 * or the client: nothing that could carry the key.
 */
function report(
  bucket: unknown,
  count: number,
  reason: "out_of_scope" | "list_failed" | "still_stored",
  status?: number,
) {
  console.error("[storage] photo delete failed", {
    bucket: typeof bucket === "string" ? bucket : "?",
    count,
    reason,
    ...(status === undefined ? {} : { status }),
  });
}
