import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { agreementPdf, agreementToSignPdf } from "@/lib/agreement/pdf";
import { requireMembership } from "@/lib/session";

/**
 * The rental agreement as a PDF: /my-shop/orders/<order>/agreement/<id>/pdf
 * is a signed one, for "Show PDF"; …/agreement/to-sign/pdf?language=th is
 * the order's, to print and sign by hand. Read as the signed-in member,
 * drawn and sent; nothing is stored or cached. The fonts are packed with it
 * by next.config.ts.
 *
 * It holds a customer's details and signature, so nobody gets one unasked: a
 * prefetch gets nothing, and HEAD is refused (without its own, Next.js would
 * answer one by running GET).
 */
export const dynamic = "force-dynamic";

/** No agreement's id: those are UUIDs. */
const TO_SIGN = "to-sign";

const headers = { "Cache-Control": "private, no-store" };

const PREFETCH = ["sec-purpose", "purpose", "x-purpose", "x-moz"];
function isPrefetch(request: Request): boolean {
  if (request.headers.has("next-router-prefetch")) return true;
  return PREFETCH.some((name) =>
    /prefetch|prerender|preview/i.test(request.headers.get(name) ?? ""),
  );
}

export function HEAD() {
  return new Response(null, {
    status: 405,
    headers: { ...headers, Allow: "GET" },
  });
}

export async function GET(
  request: Request,
  { params }: RouteContext<"/[tenant]/orders/[id]/agreement/[agreement]/pdf">,
) {
  if (isPrefetch(request)) return new Response(null, { status: 204, headers });
  const { tenant: slug, id, agreement } = await params;
  const { membership } = await requireMembership(slug);
  const shop = membership.tenant.id;
  const db = await createClient();
  const asked = new URL(request.url).searchParams.get("language");
  const answer =
    agreement === TO_SIGN
      ? await agreementToSignPdf(
          db,
          shop,
          id,
          asked === "en" || asked === "th" ? asked : undefined,
        )
      : await agreementPdf(db, shop, id, agreement);

  if (answer.kind === "ready")
    return new Response(Buffer.from(answer.pdf), {
      headers: {
        ...headers,
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${answer.name}.pdf"`,
      },
    });
  const t = await getTranslations("AgreementPdf");
  const [status, words] =
    answer.kind === "refused"
      ? [409, t(`refused.${answer.reason}`)]
      : answer.kind === "not_found"
        ? [404, t("notFound")]
        : [503, t("failed")];
  return new Response(words, {
    status,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
  });
}
