// Waiting for PostgREST before the database tests start (PR 2e).
//
// In CI the stack starts on a fresh volume: PostgREST comes up before the
// baseline is loaded, its first schema-cache load fails (schema "platform"
// does not exist) and it goes into its reconnect back-off (1, 2, 4, 8 s ...).
// A reload message (NOTIFY pgrst) that arrives meanwhile is acted on only
// when the back-off ends, and until then every request is answered 503
// PGRST002 ("Could not query the database for the schema cache"). So the
// test setup waits, after everything it does, until PostgREST's admin server
// says it is ready AND its schema cache holds what the database holds now:
// a 200 from /ready alone could come from a cache loaded before the last
// change. The comparison is a fingerprint of names (each relation with its
// columns, each routine), read from the catalog on one side and from the
// admin /schema_cache on the other. Nothing is created to probe with.

export type Fetch = (url: string) => Promise<{ status: number; text(): Promise<string> }>;

/**
 * The database's side of the fingerprint: what PostgREST puts in its cache
 * for the exposed schemas (public, platform). Relations of the kinds it
 * reads, with their columns; functions and procedures by name, trigger
 * functions left out as PostgREST leaves them out. Code-unit (C) order.
 */
export const SCHEMA_FINGERPRINT_SQL = `
  select x from (
    select 'R ' || n.nspname || '.' || c.relname || ':' ||
           coalesce((select string_agg(a.attname, ',' order by a.attname collate "C")
                       from pg_catalog.pg_attribute a
                      where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '') as x
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'platform') and c.relkind in ('r', 'v', 'm', 'f', 'p')
    union
    select 'F ' || n.nspname || '.' || p.proname
      from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'platform') and p.prokind in ('f', 'p')
       and p.prorettype <> 'pg_catalog.trigger'::pg_catalog.regtype
  ) s
  order by x collate "C"`;

type QualifiedName = { qiSchema: string; qiName: string };
type SchemaCache = {
  dbTables: [QualifiedName, { tableColumns: Record<string, unknown> }][];
  dbRoutines: [QualifiedName, unknown][];
};

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** PostgREST's side of the fingerprint, from its admin /schema_cache. */
export function cacheFingerprint(cache: unknown): string[] {
  const c = cache as SchemaCache;
  const lines = new Set<string>();
  for (const [q, t] of c.dbTables)
    lines.add(
      `R ${q.qiSchema}.${q.qiName}:${Object.keys(t.tableColumns).sort(byCodeUnit).join(",")}`,
    );
  for (const [q] of c.dbRoutines) lines.add(`F ${q.qiSchema}.${q.qiName}`);
  return [...lines].sort(byCodeUnit);
}

const sample = (xs: string[]) =>
  xs.length ? ` (${xs.slice(0, 3).join("; ")}${xs.length > 3 ? "; ..." : ""})` : "";

/**
 * Waits until PostgREST's admin server answers /ready with 200 and its
 * schema cache equals `expected` (SCHEMA_FINGERPRINT_SQL's rows), asking
 * every `intervalMs`. After `limitMs` it throws, giving PostgREST's last
 * answer. Returns how long it waited.
 */
export async function waitForRestReady({
  adminUrl,
  expected,
  limitMs = 60_000,
  intervalMs = 250,
  fetchFn = fetch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  adminUrl: string;
  expected: string[];
  limitMs?: number;
  intervalMs?: number;
  fetchFn?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ waitedMs: number }> {
  const base = adminUrl.replace(/\/$/, "");
  const want = new Set(expected);
  const start = now();
  let last = "none yet";
  for (;;) {
    const url = `${base}/ready`;
    try {
      const ready = await fetchFn(url);
      const body = await ready.text();
      if (ready.status !== 200) {
        last = `/ready answered ${ready.status}${body ? `: ${body.slice(0, 300)}` : ""}`;
      } else {
        const res = await fetchFn(`${base}/schema_cache`);
        const text = await res.text();
        if (res.status !== 200) {
          last = `/ready answered 200, /schema_cache ${res.status}: ${text.slice(0, 300)}`;
        } else {
          const have = cacheFingerprint(JSON.parse(text));
          const missing = expected.filter((x) => !have.includes(x));
          const extra = have.filter((x) => !want.has(x));
          if (missing.length === 0 && extra.length === 0) return { waitedMs: now() - start };
          last = `/ready answered 200, but its schema cache differs from the database: ${missing.length} missing${sample(missing)}, ${extra.length} extra${sample(extra)}`;
        }
      }
    } catch (error) {
      const e = error as { cause?: { code?: string }; message?: string };
      last = `no answer from ${url} (${e.cause?.code ?? e.message})`;
    }
    if (now() - start >= limitMs)
      throw new Error(
        `PostgREST was not ready with the schema as it is after ${limitMs / 1000} s (${base}). Its last answer: ${last}`,
      );
    await sleep(intervalMs);
  }
}
