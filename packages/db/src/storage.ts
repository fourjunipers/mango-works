import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { supabaseUrl } from "./env";
import {
  isListedInFolder,
  isPhotoInScope,
  MAX_FOLDER_DEPTH,
  shopFolder,
  type PhotoFolderScope,
  type PhotoScope,
} from "./storage-paths";
import { listFiles } from "./storage-list";

/**
 * Supabase Storage for the server, whatever the switch says
 * (neon-move-plan.md, stage 5 build outline, row 5.1). `.storage` is not on
 * the Neon side: a Neon-side client's fetch refuses every address outside
 * the Data API's. So the marketplace's server files that remove or list
 * photos take their storage client from here, and it always uses Supabase,
 * until stage 6's file-storage module replaces it. No site turns the switch
 * on before stage 8, and stage 8 needs stage 6.
 *
 * The client is made as admin.ts makes its own with the switch off. Only
 * `.storage` is handed out: the database goes through the factories. The
 * user's own Storage client is gone (issue #157, D5): its deletes were
 * refused, so every delete is deletePhotos() or deletePhotoFolder() below.
 * The browser's uploads (components/photo-picker.tsx) use @mango/db/client,
 * which has no Neon side (K3).
 */

/**
 * Storage with the service-role key, or null when the key in use is not of
 * the service role's form (isServiceRoleKey(); issue #284 B). Not exported
 * (issue #280 point 1): it is reached only through deletePhotos() and
 * deletePhotoFolder(), after their checks. ESLint names it in this file
 * alone (`mango/service-role-key-only`, issue #277).
 */
function createAdminStorageClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!isServiceRoleKey(key)) return null;
  return createClient<Database>(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).storage;
}

/** A Supabase secret key: sb_secret_, then its own characters. */
const SECRET_KEY = /^sb_secret_[A-Za-z0-9_-]+$/;

/**
 * Whether `key` has the service role's form (issue #284 B; Mark, 17 Dec
 * 2026), and nothing looser (PR 188's lesson): either a secret key
 * (`sb_secret_` and its characters), or a JWT of exactly three parts, each
 * strict base64url (written as it would be encoded again), whose header is
 * a JSON object and whose payload is a JSON object with `role` exactly
 * "service_role". The signature is not checked here: Storage checks it, and
 * a key it refuses answers 401 or 403, which keeps the file. The point is
 * the key that isn't the service role's (the anon key, a publishable key):
 * with it remove() answers [] and info() Storage's not-found, so every
 * delete would read as done.
 */
function isServiceRoleKey(key: unknown): key is string {
  if (typeof key !== "string") return false;
  if (SECRET_KEY.test(key)) return true;
  const parts = key.split(".");
  if (parts.length !== 3) return false;
  const [header, payload, signature] = parts.map(decodePart);
  return (
    isPlainObject(header) &&
    isPlainObject(payload) &&
    payload.role === "service_role" &&
    signature !== undefined
  );
}

/**
 * A JWT part parsed as JSON (null when it isn't JSON), or undefined when
 * the part isn't strict base64url: empty, or not exactly what its bytes
 * encode to again. Node's decoder is lenient (it skips `=`, white space and
 * stray bits, and takes `+` and `/`), so the part is encoded again and must
 * come back the same.
 */
function decodePart(part: string): unknown {
  if (part === "") return undefined;
  const bytes = Buffer.from(part, "base64url");
  if (bytes.toString("base64url") !== part) return undefined;
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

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
// Neither runs unless the key in use has the service role's form (issue
// #284 B): anything else is refused before any request, and the photos stay
// listed.
//
// Every answer is checked. A file remove() does not answer for is looked up
// by its exact path (info(), with the service role; issue #280 point 6),
// each segment encoded (issue #284 A):
// Storage's own not-found counts as deleted, so a save sent twice works;
// the file there, or any other answer, counts as kept. Not list(): its
// search ignores case and matches by prefix, and a vendor can upload names
// that sort before the file (or delete one between two pages), so a page
// can miss it. Not exists(): it is a HEAD, with no body, and answers a
// missing file and a missing bucket alike (a bare 400). Neon stage 6 does
// the same lookup as a HEAD of the exact key on R2.

export type { PhotoFolderScope, PhotoScope } from "./storage-paths";
/** The path check deletePhotos() makes, for a save to make before it writes a new path. */
export { isPhotoInScope } from "./storage-paths";

/** `kept`: the paths that may still be stored, every one asked about if unsure. */
export type PhotoDeleteResult = { ok: true } | { ok: false; kept: string[] };

type Storage = NonNullable<ReturnType<typeof createAdminStorageClient>>;

/** Storage takes up to 1,000 paths a call; we send fewer. */
const REMOVE_BATCH = 100;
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
  const storage = createAdminStorageClient();
  if (storage === null) {
    report(scope.bucket, wanted.length, "not_service_role");
    return { ok: false, kept: wanted };
  }
  return removeAndConfirm(storage, scope.bucket, wanted);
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
  if (storage === null) {
    report(scope.bucket, 0, "not_service_role");
    return { ok: false, kept: [root] };
  }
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
  let answer: InfoAnswer | undefined;
  for (const p of paths) {
    if (confirmed.has(p)) continue;
    const stored = await isStored(storage, bucket, p);
    if (stored === false) continue;
    kept.push(p);
    if (stored !== true) answer ??= stored;
  }
  if (kept.length === 0) return { ok: true };
  report(bucket, kept.length, "still_stored", status, answer);
  return { ok: false, kept };
}

/**
 * What info() answered when it couldn't say: its HTTP status, and its code
 * when that is plain letters (`^[A-Za-z]{1,40}$`), else neither. For the
 * log, so the first hosted delete that keeps a file shows hosted Storage's
 * answer (issue #284; Mark, 17 Dec 2026). Never its text.
 */
type InfoAnswer = { status?: number; code?: string };

function infoAnswer(error: unknown): InfoAnswer {
  const e = (error ?? {}) as { status?: unknown; code?: unknown };
  return {
    ...(typeof e.status === "number" ? { status: e.status } : {}),
    ...(typeof e.code === "string" && /^[A-Za-z]{1,40}$/.test(e.code)
      ? { code: e.code }
      : {}),
  };
}

/** A path as info()'s address needs it: each segment encoded (storage-js puts it in as it is). */
const encodePath = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");

/**
 * Whether Storage holds an object at exactly `path`, case included: info()
 * reads the one object by its full name, with no listing and no paging.
 * The name is sent encoded, segment by segment (issue #284 A): storage-js
 * puts it into the address as it is, so a listed name holding `?`, `#`,
 * `%` or a space would otherwise ask about another object, whose not-found
 * would read as "gone". (deletePhotoFolder() lists the folder again after,
 * which caught it; this makes the lookup right on its own.) false only for
 * Storage's own not-found; any other error, or none (whatever came back),
 * keeps the file: what info() answered, or true.
 */
async function isStored(
  storage: Storage,
  bucket: string,
  path: string,
): Promise<boolean | InfoAnswer> {
  try {
    const { error } = await storage.from(bucket).info(encodePath(path));
    if (error) return isNoSuchKey(error) ? false : infoAnswer(error);
    return true;
  } catch (e) {
    return infoAnswer(e);
  }
}

/**
 * Storage's answer for "no such object", matched by HTTP status and code
 * together: status 400 or 404, each with code NoSuchKey (Mark, 16 Dec
 * 2026). Local Storage (storage-api v1.82.1, the Supabase CLI stack)
 * answers 400 with `{ statusCode: "404", code: "NoSuchKey" }`, which the
 * marketplace's tests/db/photo-delete.test.ts pins; hosted Storage's answer
 * hasn't been observed, so a 404 is accepted too. A missing bucket is code
 * NoSuchBucket, a refused key 401 or 403, an outage 5xx, a failed fetch a
 * StorageUnknownError with no status: none of them is gone.
 */
function isNoSuchKey(error: unknown): boolean {
  // Only a StorageApiError carries a status and a code.
  const e = (error ?? {}) as { status?: unknown; code?: unknown };
  return (e.status === 400 || e.status === 404) && e.code === "NoSuchKey";
}

/** Every file under `root`, or null if the folder can't be listed in full. */
async function listFolder(storage: Storage, bucket: string, root: string) {
  const files = await listFiles(storage, bucket, root.slice(0, -1), {
    maxDepth: MAX_FOLDER_DEPTH,
    maxFiles: MAX_FOLDER_FILES,
  });
  return files === null ? null : files.map((f) => f.path);
}

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown; statusCode?: unknown } | null) ?? {};
  const n = Number(s.status ?? s.statusCode);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * One line for the server's log: the bucket, how many paths, why,
 * Storage's status if any, and for a kept file what info() answered (its
 * status, and its code only when plain letters). Never a path's owner, a
 * header, an error's text or the client: nothing that could carry the key.
 */
function report(
  bucket: unknown,
  count: number,
  reason: "out_of_scope" | "not_service_role" | "list_failed" | "still_stored",
  status?: number,
  info?: InfoAnswer,
) {
  console.error("[storage] photo delete failed", {
    bucket: typeof bucket === "string" ? bucket : "?",
    count,
    reason,
    ...(status === undefined ? {} : { status }),
    ...(info?.status === undefined ? {} : { infoStatus: info.status }),
    ...(info?.code === undefined ? {} : { infoCode: info.code }),
  });
}
