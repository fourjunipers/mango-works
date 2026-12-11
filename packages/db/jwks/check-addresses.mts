// The runbook's read-only check of the two addresses registered with Neon
// (neon-move-plan.md §8b.7: "each registered address answers 200 with no
// redirect"; a redirect is an outage on Neon, T2):
//
//   node packages/db/jwks/check-addresses.mts <platform address> <Moto Mangos address>
//
// For each address: the status, whether it redirects (any 3xx; redirects are
// never followed), whether a key carries a private part, and the kids served.
// Then whether both files hold the same keys (same kids, same key material).
// It prints no key material, only kids. Exit 0 when both answer 200 with no
// redirect, both hold a key set with no private part, and the two sets are
// the same; exit 1 otherwise. A rotation's read-backs also compare the kids
// printed here with the intended set (§8b.7).
import { KID_PATTERN } from "../src/signer/keys.ts";

type Key = { kid: string; x: string; y: string };
type Checked = {
  ok: boolean;
  line: string;
  keys: Key[] | null;
};

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;

function allowed(address: string): URL {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error(`not an address: give two https addresses`);
  }
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && LOOPBACK.test(url.hostname)) return url;
  throw new Error(
    `${url.origin} is not https: Neon reads the key set over https`,
  );
}

const printable = (kid: unknown) =>
  typeof kid === "string" && KID_PATTERN.test(kid)
    ? kid
    : "(a kid that is not printable)";

async function checkOne(url: URL, fetchFn: typeof fetch): Promise<Checked> {
  const at = url.href;
  let res: Response;
  try {
    res = await fetchFn(url, {
      redirect: "manual",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    const e = error as { cause?: { code?: string }; name?: string };
    return {
      ok: false,
      keys: null,
      line: `${at}: no answer (${e.cause?.code ?? e.name ?? "error"})`,
    };
  }
  const redirect = (res.status >= 300 && res.status < 400) || res.redirected;
  const head = `${at}: status ${res.status}, redirect: ${redirect ? "yes" : "no"}`;
  if (redirect || res.status !== 200)
    return { ok: false, keys: null, line: head };

  let body: unknown;
  try {
    body = JSON.parse(await res.text());
  } catch {
    return { ok: false, keys: null, line: `${head}, not a key set (not JSON)` };
  }
  const list = (body as { keys?: unknown })?.keys;
  if (!Array.isArray(list) || list.length === 0)
    return { ok: false, keys: null, line: `${head}, not a key set (no keys)` };
  const privatePart = list.some(
    (k) => typeof k === "object" && k !== null && "d" in k,
  );
  const keys: Key[] = list.map((k) => ({
    kid: String((k as Key)?.kid),
    x: String((k as Key)?.x),
    y: String((k as Key)?.y),
  }));
  const wellFormed =
    keys.every((k) => KID_PATTERN.test(k.kid)) &&
    new Set(keys.map((k) => k.kid)).size === keys.length;
  const kids = list.map((k) => printable((k as Key)?.kid)).join(", ");
  return {
    ok: !privatePart && wellFormed,
    keys,
    line: `${head}, private part: ${privatePart ? "YES (never serve this)" : "no"}, kids: ${kids}${wellFormed ? "" : " (a kid missing, unprintable or repeated)"}`,
  };
}

const fingerprint = (keys: Key[]) =>
  keys
    .map((k) => `${k.kid}\u0000${k.x}\u0000${k.y}`)
    .sort()
    .join("\u0001");

export async function checkAddresses(
  addresses: string[],
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; lines: string[] }> {
  if (addresses.length !== 2)
    throw new Error(
      "give the two addresses registered with Neon (platform, Moto Mangos)",
    );
  const urls = addresses.map(allowed);
  const results = await Promise.all(urls.map((u) => checkOne(u, fetchFn)));
  const lines = results.map((r) => r.line);
  const [a, b] = results.map((r) => r.keys);
  const same = !!a && !!b && fingerprint(a) === fingerprint(b);
  lines.push(`same keys: ${a && b ? (same ? "yes" : "no") : "cannot tell"}`);
  return { ok: results.every((r) => r.ok) && same, lines };
}

// exitCode, never process.exit(): exiting with fetch's sockets still open
// crashes Node on Windows (0xC0000409).
if (import.meta.main) {
  try {
    const { ok, lines } = await checkAddresses(process.argv.slice(2));
    for (const line of lines) console.log(line);
    console.log(ok ? "result: ok" : "result: NOT ok");
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.error(
      `usage: node packages/db/jwks/check-addresses.mts <address> <address> (${(error as Error).message})`,
    );
    process.exitCode = 2;
  }
}
