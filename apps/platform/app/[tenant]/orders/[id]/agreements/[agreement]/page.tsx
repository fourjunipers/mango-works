import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { AgreementText } from "@/components/agreement/agreement-text";
import { Fact, Part, RentalPart, SheetHead, Totals } from "@/components/agreement/sheet-parts";
import { SignatureImage } from "@/components/agreement/signature";
import { BackLink } from "@/components/back-link";
import { requireTab } from "@/lib/access";
import { detailFields } from "@/lib/agreement/details";
import type { Language } from "@/lib/agreement/form";
import { readAgreement } from "@/lib/agreement/order-data";
import { moment, vehicles } from "@/lib/agreement/show";
import { agreementPaths } from "@/lib/agreement/signed";
import { fill, words } from "@/lib/agreement/words/v2";
import { nameOf } from "@/lib/customer-choices";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("Agreements"))("signedTitle") };
}

/**
 * A signed agreement, read by the staff: the page as the customer signed it,
 * in the language they read, out of what was stored then. Nothing of today's
 * order, terms or customer is on it.
 */
export default async function SignedAgreementPage({
  params,
}: PageProps<"/[tenant]/orders/[id]/agreements/[agreement]">) {
  const { tenant: slug, id, agreement: agreementId } = await params;
  const { membership } = await requireTab(slug, "orders");
  const [t, locale, read] = await Promise.all([
    getTranslations("Agreements"),
    getLocale(),
    readAgreement(membership.tenant.id, agreementId),
  ]);
  const back = <BackLink href={agreementPaths(slug, id).order} label={t("toOrder")} />;
  if (!read.ok || read.agreement.order_id !== id)
    return (
      <>
        {back}
        <p role="alert" className="mt-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-destructive">
          {t(!read.ok && read.reason === "not_allowed" ? "notAllowed" : !read.ok && read.reason === "failed" ? "unread" : "notFound")}
        </p>
      </>
    );
  const { agreement } = read;
  const { language, texts, content, details } = agreement;
  const { order, cover } = content;
  const w = words[language];
  return (
    <>
      {back}
      <p className="mb-4 text-sm text-muted-foreground">
        {t("at", { time: moment(agreement.signed_at, order.time_zone, locale as Language) })}
        {agreement.given_by_name && ` · ${t("givenBy", { name: agreement.given_by_name })}`}
      </p>
      {agreement.erased_at && <p className="mb-4 rounded-lg border bg-card p-3 text-sm">{t("erased")}</p>}
      <article lang={language} data-testid="signed-agreement" className="max-w-[720px] space-y-4">
        <SheetHead order={order} language={language} />
        <Part title={w.details}>
          {texts.notice !== null && (
            <div className="mb-5 rounded-lg border p-3">
              <h3 className="mb-2 font-semibold">{w.notice}</h3>
              <AgreementText text={texts.notice} />
            </div>
          )}
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {detailFields.map(
              (field) =>
                details[field] && (
                  <Fact key={field} label={w[field]}>
                    {field === "nationality" ? nameOf(details[field], "region", language) : details[field]}
                  </Fact>
                ),
            )}
          </dl>
        </Part>
        <RentalPart order={order} language={language} />
        <Part title={w.terms}>
          <AgreementText text={texts.terms} />
        </Part>
        {texts.ticks.length > 0 && (
          <Part title={w.ticks}>
            <ul className="space-y-2">
              {texts.ticks.map((sentence, i) => (
                <li key={i} className="flex gap-3">
                  <span aria-hidden>✓</span>
                  <span className="min-w-0 wrap-anywhere">{sentence}</span>
                </li>
              ))}
            </ul>
          </Part>
        )}
        {cover.answer === "on_order" ? (
          <Part title={w.cover}>
            <p>{w.coverOnOrder}</p>
          </Part>
        ) : (
          cover.question && (
            <Part title={w.cover}>
              <p className="wrap-anywhere">{cover.question}</p>
              <p className="mt-2 font-semibold wrap-anywhere">{cover.chosen}</p>
              {vehicles(order) > 1 && <p className="mt-3 text-sm">{fill(w.coverVehicles, { count: vehicles(order) })}</p>}
            </Part>
          )
        )}
        <Part title={w.sign}>
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            <Fact label={w.date}>{moment(agreement.signed_at, order.time_zone, language)}</Fact>
            <Fact label={w.name}>{details.name}</Fact>
          </dl>
          <div className="mt-4">
            <Totals order={order} language={language} />
            {cover.question && cover.answer !== "on_order" && <p className="mt-1 text-sm">{w.answerTotal}</p>}
          </div>
          {agreement.strokes && (
            <>
              <p className="mt-5 mb-1 font-medium">{w.signature}</p>
              <SignatureImage strokes={agreement.strokes} label={w.signature} className="max-w-md rounded-lg border p-2" />
            </>
          )}
        </Part>
      </article>
    </>
  );
}
