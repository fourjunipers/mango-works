import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { atMostOne } from "@mango/db/rows";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page";
import { BuyerForm, PaperToLines } from "@/components/papers/buyer-form";
import { MakeAgain } from "@/components/papers/make-again";
import { readOrderBuyer } from "@/lib/papers-buyer";
import { orderPapers } from "@/lib/papers-data";
import { isPaperId } from "@/lib/papers-kinds";
import { canPapers } from "@/lib/papers-permissions";
import { requireMembership } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Papers.to");
  return { title: t("title") };
}

/**
 * "Paper to" of one order (documents-and-emails.md part 1.3): who its papers
 * are made out to, and, for owners and managers, a paper made again.
 *
 * NOT YET TRIED ON THE DATABASE. No page links here before that migration is
 * in; until then it says that it isn't open yet.
 */
export default async function PaperToPage({
  params,
}: PageProps<"/[tenant]/papers/to/[order]">) {
  const { tenant: slug, order: id } = await params;
  const { membership } = await requireMembership(slug);
  const { role, tenant } = membership;
  if (!canPapers(role, "read") || !isPaperId(id)) notFound();
  const db = await createClient();
  const [t, found, buyer, papers] = await Promise.all([
    getTranslations("Papers.to"),
    atMostOne(db.from("orders").select("number").eq("tenant_id", tenant.id).eq("id", id)),
    readOrderBuyer(db, tenant.id, id),
    orderPapers(db, tenant.id, id),
  ]);
  if ((!found.error && !found.data) || buyer.kind === "not_found") notFound();
  const number = String(found.data?.number ?? "");
  const made =
    papers.kind === "ready"
      ? papers.data.flatMap((p) => (p.paper && (p.kind === "TI" || p.kind === "RC") ? [p.paper] : []))
      : [];
  return (
    <>
      <BackLink href={`/${slug}/orders/${id}`} label={t("back", { number })} />
      <PageHeader title={t("title")} intro={t("intro", { number })} />
      <div className="max-w-3xl space-y-6">
        {buyer.kind !== "ready" ? (
          <p role="note" className="rounded-lg border bg-card p-4 text-sm">
            {t(buyer.kind === "not_there" ? "notThere" : "failed")}
          </p>
        ) : (
          <>
            <div className="rounded-lg border bg-card p-4 text-sm">
              <p className="text-muted-foreground">{t("next")}</p>
              <PaperToLines to={buyer.data.paper_to} />
            </div>
            <BuyerForm
              key={JSON.stringify([buyer.data.customer_id, buyer.data.saved])}
              slug={slug}
              order={id}
              buyer={buyer.data}
            />
            {canPapers(role, "list") && made.length > 0 && (
              <MakeAgain slug={slug} papers={made} to={buyer.data.paper_to} />
            )}
          </>
        )}
      </div>
    </>
  );
}
