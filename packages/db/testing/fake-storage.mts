/**
 * A fake Supabase Storage for unit tests of photo deletes (issue #157):
 * a global fetch that keeps files in memory and answers the calls the
 * storage module makes (`remove()`, `list()`, `info()`, and nothing else).
 *
 * It behaves as Supabase does with today's policies on `storage.objects`
 * (insert and delete, no select): with the anon key and a user's token a
 * bulk `remove()` answers `200 []` and deletes nothing, and `list()` answers
 * `[]`. With the service-role key both work. `fail` makes every call of one
 * kind answer 500, as a Storage outage would.
 *
 * As real Storage answers (storage-api v1.82.1, the Supabase CLI stack, 16
 * Dec 2026; issue #280 point 6):
 * - `list()`'s search ignores case and matches by prefix, and names sort with
 *   case folded, upper case first among names that differ only in case
 *   (`X.WEBP`, `x.webp`, the folder `x.webp/`, `X.WEBPx`);
 * - `info(path)` (GET /object/info/<bucket>/<path>) looks the exact name up,
 *   case included, with any key (the photo buckets are public): 200 with the
 *   object, or HTTP 400 with `{ statusCode: "404", code: "NoSuchKey" }` for
 *   no such object and `code: "NoSuchBucket"` for no such bucket.
 *
 * The path is read as a server reads it (issue #284 A): the URL's path only,
 * after the URL's own parsing (no query, no fragment, dot segments such as
 * `%2e%2e` resolved), then each segment decoded. So a name sent unencoded
 * (`x?y.webp`) asks about another object (`x`), as on real Storage.
 *
 * Test code only (ESLint keeps `@mango/db/testing*` out of app code).
 */
import { vi } from "vitest";

export type FakeStorageRequest = {
  method: string;
  url: string;
  apikey: string | null;
  body: unknown;
};

export type FakeStorage = {
  /** Every file, as `<bucket>/<path>`. */
  files: Set<string>;
  /** Every request that reached Storage, in order. */
  requests: FakeStorageRequest[];
  /** Calls of this kind answer 500. */
  fail: { remove: boolean; list: boolean; info: boolean };
  /**
   * `info()` answers this instead, whatever is stored: a status and a body
   * (a string is sent as it is, anything else as JSON), or "network" (the
   * fetch itself fails).
   */
  infoAnswer: null | "network" | { status: number; body: unknown };
  /** `remove()` deletes nothing and answers `[]`, whatever the key. */
  refuseRemove: boolean;
  has(bucket: string, path: string): boolean;
  add(bucket: string, ...paths: string[]): void;
};

/**
 * Stubs the global fetch with a fake Storage at `<supabaseUrl>/storage/v1`.
 * Only a request with `serviceKey` as its apikey may read or delete.
 * Anything else (another address, another call) throws, so a test sees it.
 */
export function fakeStorage(opts: {
  supabaseUrl: string;
  serviceKey: string;
  /** Called with each request as it arrives ("DELETE shop-photos", "POST list"). */
  onRequest?: (entry: string) => void;
}): FakeStorage {
  const origin = new URL(opts.supabaseUrl).origin;
  const base = `${new URL(opts.supabaseUrl).pathname.replace(/\/$/, "")}/storage/v1/object`;
  /** What follows `prefix` in the request's path, each segment decoded, or null. */
  const route = (url: URL, prefix: string) =>
    url.origin === origin && url.pathname.startsWith(`${base}${prefix}`)
      ? url.pathname
          .slice(`${base}${prefix}`.length)
          .split("/")
          .map(decodeURIComponent)
          .join("/")
      : null;
  const store: FakeStorage = {
    files: new Set(),
    requests: [],
    fail: { remove: false, list: false, info: false },
    infoAnswer: null,
    refuseRemove: false,
    has: (bucket, path) => store.files.has(`${bucket}/${path}`),
    add: (bucket, ...paths) => {
      for (const p of paths) store.files.add(`${bucket}/${p}`);
    },
  };

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const outage = () =>
    json({ statusCode: "500", error: "internal", message: "outage" }, 500);

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      const raw = typeof init?.body === "string" ? init.body : null;
      const body: unknown = raw === null ? null : JSON.parse(raw);
      const apikey = headers.get("apikey");
      store.requests.push({ method, url, apikey, body });
      opts.onRequest?.(
        `storage ${method === "DELETE" ? "remove" : method === "POST" ? "list" : method}`,
      );
      const service = apikey === opts.serviceKey;
      const parsed = new URL(url);

      const infoMatch = route(parsed, "/info/");
      if (method === "GET" && infoMatch !== null) {
        if (store.fail.info) return outage();
        const answer = store.infoAnswer;
        if (answer === "network") throw new TypeError("fetch failed");
        if (answer !== null)
          return typeof answer.body === "string"
            ? new Response(answer.body, { status: answer.status })
            : json(answer.body, answer.status);
        const cut = infoMatch.indexOf("/");
        const bucket = infoMatch.slice(0, cut);
        const path = infoMatch.slice(cut + 1);
        if (!BUCKETS.has(bucket))
          return json(
            {
              statusCode: "404",
              error: "Bucket not found",
              message: "Bucket not found",
              code: "NoSuchBucket",
            },
            400,
          );
        if (!store.files.has(`${bucket}/${path}`))
          return json(
            {
              statusCode: "404",
              error: "not_found",
              message: "Object not found",
              code: "NoSuchKey",
            },
            400,
          );
        return json({
          id: `id-${path}`,
          name: path,
          bucket_id: bucket,
          version: "v1",
          size: 1,
          content_type: "image/webp",
          is_delete_marker: false,
        });
      }

      const listMatch = route(parsed, "/list/");
      if (method === "POST" && listMatch !== null) {
        if (store.fail.list) return outage();
        if (!service) return json([]);
        const b = body as {
          prefix: string;
          limit?: number;
          offset?: number;
          search?: string;
        };
        return json(listing(store, listMatch, b));
      }

      const removeMatch = route(parsed, "/");
      if (
        method === "DELETE" &&
        removeMatch !== null &&
        !removeMatch.includes("/")
      ) {
        if (store.fail.remove) return outage();
        const { prefixes } = body as { prefixes: string[] };
        if (!service || store.refuseRemove) return json([]);
        const deleted = [];
        for (const p of prefixes) {
          if (store.files.delete(`${removeMatch}/${p}`))
            deleted.push({ name: p, bucket_id: removeMatch, id: `id-${p}` });
        }
        return json(deleted);
      }

      throw new Error(`fake storage: unexpected ${method} ${url}`);
    },
  );
  return store;
}

const BUCKETS = new Set(["shop-photos", "model-photos", "catalog-photos"]);

/** Storage's name order: case folded, then upper case first; a file before a folder of the same name. */
function byName(
  x: { name: string; id: string | null },
  y: { name: string; id: string | null },
) {
  const fold = (n: string) => n.toLowerCase();
  if (fold(x.name) !== fold(y.name))
    return fold(x.name) < fold(y.name) ? -1 : 1;
  if (x.name !== y.name) return x.name < y.name ? -1 : 1;
  return (x.id === null ? 1 : 0) - (y.id === null ? 1 : 0);
}

/** What Storage's list answers: the folder's direct children, files and folders. */
function listing(
  store: FakeStorage,
  bucket: string,
  b: { prefix: string; limit?: number; offset?: number; search?: string },
) {
  const folder = b.prefix === "" ? "" : `${b.prefix.replace(/\/+$/, "")}/`;
  const entries = new Map<string, { name: string; id: string | null }>();
  const folders = new Map<string, { name: string; id: string | null }>();
  for (const key of store.files) {
    if (!key.startsWith(`${bucket}/${folder}`)) continue;
    const rest = key.slice(`${bucket}/${folder}`.length);
    const [first, ...more] = rest.split("/");
    if (!first) continue;
    if (more.length > 0) folders.set(first, { name: first, id: null });
    else entries.set(first, { name: first, id: `id-${rest}` });
  }
  const search = (b.search ?? "").toLowerCase();
  const names = [...entries.values(), ...folders.values()]
    .filter((e) => e.name.toLowerCase().startsWith(search))
    .sort(byName);
  const offset = b.offset ?? 0;
  return names.slice(offset, offset + (b.limit ?? 100));
}
