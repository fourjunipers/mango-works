import { agreementSamples } from "@/lib/agreement/pdf-samples";
import { drawAgreement, drawAgreementToSign } from "@/lib/papers/agreement/draw";
import { drawPaper } from "@/lib/papers/draw";
import { sampleRouteIsOn } from "@/lib/papers/live";
import { samples } from "@/lib/papers/samples";

/**
 * One invented sample paper as a PDF: /api/papers/sample?name=12-agreement.
 * It is how we see that pdfkit runs and the fonts load in the built app and
 * on Netlify (tests/papers/built-app.papers.mts; a branch deploy), and what
 * a page costs there: the Server-Timing header says how long the drawing
 * took. Not there unless PAPERS_SAMPLE_ROUTE is "on" and
 * PAPERS_ENVIRONMENT names a place that isn't live (lib/papers/live.ts). It reads no database and takes nothing but a name.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!sampleRouteIsOn()) return new Response(null, { status: 404 });
  const name = new URL(request.url).searchParams.get("name");
  const all = [...samples, ...agreementSamples];
  const sample = name ? all.find((s) => s.name === name) : samples[0];
  if (!sample) return new Response(null, { status: 404 });

  const started = performance.now();
  const pdf =
    "signed" in sample
      ? await drawAgreement(sample.signed, { test: true })
      : "offer" in sample
        ? await drawAgreementToSign(sample.offer, { test: true, printedAt: sample.printedAt })
        : await drawPaper(sample.paper, {
            test: true,
            copy: sample.copy,
            passportNumber: sample.passportNumber,
          });
  return new Response(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${sample.name}.pdf"`,
      "Cache-Control": "private, no-store",
      "Server-Timing": `draw;dur=${Math.round(performance.now() - started)}`,
    },
  });
}
