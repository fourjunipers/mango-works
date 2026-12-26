import { getLocale, getTranslations } from "next-intl/server";
import { buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import type { LinkFace } from "@/lib/payments/link";
import { payAction } from "./actions";
import { PayButton } from "./pay-button";

/** What the page says when "Pay" opened nothing, by the address the press came back to. */
const PROBLEMS = { wait: "wait", later: "later", try_again: "notOpened", failed: "notOpened" } as const;
type Problem = (typeof PROBLEMS)[keyof typeof PROBLEMS];
export const problemIn = (search: Record<string, unknown>): Problem | null =>
  PROBLEMS[(Object.keys(PROBLEMS) as (keyof typeof PROBLEMS)[]).find((p) => p in search)!] ?? null;

/** Null: we couldn't ask, and say nothing about money. */
export async function Face({
  face,
  secret,
  problem = null,
  here,
}: {
  face: LinkFace | null;
  secret: string;
  /** "Pay" was pressed and the provider's page didn't open. */
  problem?: Problem | null;
  /** This page's own address, to look again. */
  here: string;
}) {
  const [t, locale] = await Promise.all([getTranslations("PayLink"), getLocale()]);
  const again = (
    <a href={here} className={buttonVariants({ variant: "outline", className: "h-12 w-full" })}>
      {t("lookAgain")}
    </a>
  );
  if (!face)
    return (
      <>
        <p role="status" className="text-lg">
          {t("unread")}
        </p>
        {again}
      </>
    );
  return (
    <div className="flex flex-col gap-4" data-testid="pay-link" data-state={face.state}>
      {face.shop && <h1 className="text-xl font-semibold break-words">{face.shop}</h1>}
      {face.state === "pay" ? (
        <>
          {face.partPaid && (
            <p role="status" className="rounded-lg bg-leaf-soft px-3 py-4 font-semibold text-leaf">
              {t("partPaid")}
            </p>
          )}
          <p className="text-4xl font-bold tabular-nums">{formatMoney(face.amount!, face.currency!, locale)}</p>
          {problem && (
            <p role="alert" className="text-destructive">
              {t(problem)}
            </p>
          )}
          <form action={payAction}>
            <input type="hidden" name="link" value={secret} />
            <PayButton />
          </form>
        </>
      ) : face.state === "paid" ? (
        <p role="status" className="rounded-lg bg-leaf-soft px-3 py-4 text-lg font-semibold text-leaf">
          {t("paid")}
        </p>
      ) : (
        <>
          <p role="status" className="text-lg">
            {t(face.state)}
          </p>
          {(face.state === "checking" || face.state === "wait") && again}
        </>
      )}
    </div>
  );
}
