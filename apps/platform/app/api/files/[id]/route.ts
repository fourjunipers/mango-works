import { filesConfig } from "@/lib/files/config";
import { fileHeaders, openFile } from "@/lib/files/open";
import { answer, isSlug, isUuid, memberDb, memberOf, notHere, serverDb, statusOf } from "@/lib/files/requests";

/**
 * Opening one file (file storage part 2): /api/files/<id>?shop=<slug>. Our
 * server checks the person and the role, writes the log line, gets the file
 * from the shop's Drive and passes it on. No address of Google and no token
 * ever reaches the browser.
 *
 * Only our own pages may ask: the browser must say the request comes from
 * this site (Sec-Fetch-Site: same-origin). A picture or a link on another
 * site, or the address typed by hand, gets nothing and writes no log line.
 * While file storage is off: 404.
 *
 * A HEAD request and a prefetch open nothing: no file is fetched and no log
 * line is written for a request nobody looked at the answer of. (Without
 * its own HEAD, Next.js would answer one by running GET.)
 */
const PREFETCH = ["sec-purpose", "purpose", "x-purpose", "x-moz"];
function isPrefetch(request: Request): boolean {
  if (request.headers.has("next-router-prefetch")) return true;
  return PREFETCH.some((name) => {
    const value = (request.headers.get(name) ?? "").toLowerCase();
    return value.includes("prefetch") || value.includes("prerender") || value.includes("preview");
  });
}

export function HEAD() {
  return new Response(null, { status: 405, headers: { allow: "GET", "cache-control": "no-store" } });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const config = filesConfig();
  if (!config) return notHere();
  if (isPrefetch(request)) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (request.headers.get("sec-fetch-site") !== "same-origin") return answer({ ok: false, reason: "not_allowed" }, 403);
  const { id } = await params;
  const shop = new URL(request.url).searchParams.get("shop");
  if (!isUuid(id) || !isSlug(shop)) return answer({ ok: false, reason: "bad_input" }, 400);
  const member = await memberOf(shop);
  if (member instanceof Response) return member;

  const opened = await openFile(config, fetch, await memberDb(), serverDb(), { tenantId: member.tenantId, fileId: id });
  if (!opened.ok) return answer(opened, statusOf(opened.reason));
  return new Response(Buffer.from(opened.bytes), { status: 200, headers: fileHeaders(opened) });
}
