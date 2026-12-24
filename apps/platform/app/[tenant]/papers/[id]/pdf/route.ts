import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { paperPdf, samplePdf, type PdfAnswer } from "@/lib/papers-pdf";
import { canPapers } from "@/lib/papers-permissions";
import { requireMembership } from "@/lib/session";

/**
 * A paper as a PDF (part 2.1): /my-shop/papers/<id>/pdf, for "Show" and
 * "Print". Read as the signed-in member, drawn and sent; nothing is stored
 * or cached. /my-shop/papers/sample/pdf is one invented paper with the
 * shop's own saved details, for the owner before papers are switched on.
 * The fonts are packed with it by next.config.ts.
 *
 * An original is used up only by a press. "Print" is counted only when the
 * browser says that one of our own pages opens it in a tab (isPress). A link
 * from elsewhere, an address typed by hand and the save button of Chrome's
 * viewer (it asks for the address again) get the paper as "Show" does: with
 * COPY, not counted. A prefetch gets nothing, and HEAD is refused
 * (without its own, Next.js would answer one by running GET).
 */
export const dynamic = "force-dynamic";

/** The id of the owner's sample: no paper's (those are UUIDs). */
const SAMPLE = "sample";

const headers = { "Cache-Control": "private, no-store" };

const PREFETCH = ["sec-purpose", "purpose", "x-purpose", "x-moz"];
function isPrefetch(request: Request): boolean {
  if (request.headers.has("next-router-prefetch")) return true;
  return PREFETCH.some((name) =>
    /prefetch|prerender|preview/i.test(request.headers.get(name) ?? ""),
  );
}

const isPress = (request: Request) =>
  request.headers.get("sec-fetch-site") === "same-origin" &&
  request.headers.get("sec-fetch-dest") === "document";

export function HEAD() {
  return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
}

export async function GET(
  request: Request,
  { params }: RouteContext<"/[tenant]/papers/[id]/pdf">,
) {
  if (isPrefetch(request)) return new Response(null, { status: 204, headers });
  const { tenant: slug, id } = await params;
  const { membership } = await requireMembership(slug);
  const { role, tenant } = membership;
  let answer: PdfAnswer;
  if (id !== SAMPLE) {
    // "Print" has an address of its own: the first one asked for is the
    // original, the next ones say COPY (lib/papers-pdf.ts). "original" is
    // the owner's and manager's "Print the original again".
    const asked = isPress(request) ? new URL(request.url).searchParams.get("print") : null;
    const originalAgain = asked === "original";
    answer =
      originalAgain && !canPapers(role, "list")
        ? { kind: "not_found" }
        : await paperPdf(await createClient(), tenant.id, id, {
            print: asked === "1" || originalAgain,
            originalAgain,
          });
  } else if (canPapers(role, "settings"))
    answer = await samplePdf(await createClient(), tenant.id, {
      version: new URL(request.url).searchParams.get("version") ?? undefined,
    });
  else answer = { kind: "not_found" };

  if (answer.kind === "ready")
    return new Response(Buffer.from(answer.pdf), {
      headers: {
        ...headers,
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${answer.name}.pdf"`,
      },
    });
  const t = await getTranslations("Papers.pdf");
  const [status, words] = {
    not_found: [404, t("notFound")] as const,
    details_missing: [409, t("detailsMissing")] as const,
    tax_id_missing: [409, t("taxIdMissing")] as const,
    changed: [409, t("changed")] as const,
    failed: [503, t("failed")] as const,
  }[answer.kind];
  return new Response(words, {
    status,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
  });
}
