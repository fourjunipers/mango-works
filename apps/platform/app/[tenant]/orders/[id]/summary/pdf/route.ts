import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { summaryPdf } from "@/lib/papers-pdf";
import { requireMembership } from "@/lib/session";

/**
 * The order's summary as a PDF (part 2.4): the invoice's drawing with no
 * number, worked out when it is asked for. Read as the signed-in member; the
 * database decides who may. Nothing is stored or cached, and no number is
 * taken, so it may be asked for as often as anybody likes. The fonts are
 * packed with it by next.config.ts.
 */
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(
  _request: Request,
  { params }: RouteContext<"/[tenant]/orders/[id]/summary/pdf">,
) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireMembership(slug);
  const answer = await summaryPdf(await createClient(), membership.tenant.id, id);
  if (answer.kind === "ready")
    return new Response(Buffer.from(answer.pdf), {
      headers: {
        ...headers,
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${answer.name}.pdf"`,
      },
    });
  const t = await getTranslations("Papers.pdf");
  const found = answer.kind !== "not_found";
  return new Response(t(found ? "failed" : "notFound"), {
    status: found ? 503 : 404,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
  });
}
