/**
 * A fake Supabase Storage for unit tests of photo deletes (issue #157):
 * a global fetch that keeps files in memory and answers the three calls
 * the storage module makes (`remove()`, `list()`, and nothing else).
 *
 * It behaves as Supabase does with today's policies on `storage.objects`
 * (insert and delete, no select): with the anon key and a user's token a
 * bulk `remove()` answers `200 []` and deletes nothing, and `list()` answers
 * `[]`. With the service-role key both work. `fail` makes every call of one
 * kind answer 500, as a Storage outage would.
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
  fail: { remove: boolean; list: boolean };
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
  const base = `${opts.supabaseUrl}/storage/v1/object`;
  const store: FakeStorage = {
    files: new Set(),
    requests: [],
    fail: { remove: false, list: false },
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

      const listMatch = url.startsWith(`${base}/list/`)
        ? decodeURIComponent(url.slice(`${base}/list/`.length))
        : null;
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

      const removeMatch = url.startsWith(`${base}/`)
        ? decodeURIComponent(url.slice(`${base}/`.length))
        : null;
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

/** What Storage's list answers: the folder's direct children, files and folders. */
function listing(
  store: FakeStorage,
  bucket: string,
  b: { prefix: string; limit?: number; offset?: number; search?: string },
) {
  const folder = b.prefix === "" ? "" : `${b.prefix.replace(/\/+$/, "")}/`;
  const entries = new Map<string, { name: string; id: string | null }>();
  for (const key of store.files) {
    if (!key.startsWith(`${bucket}/${folder}`)) continue;
    const rest = key.slice(`${bucket}/${folder}`.length);
    const [first, ...more] = rest.split("/");
    if (!first) continue;
    if (more.length > 0) entries.set(first, { name: first, id: null });
    else entries.set(first, { name: first, id: `id-${rest}` });
  }
  const names = [...entries.values()]
    .filter((e) => !b.search || e.name.startsWith(b.search))
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  const offset = b.offset ?? 0;
  return names.slice(offset, offset + (b.limit ?? 100));
}
