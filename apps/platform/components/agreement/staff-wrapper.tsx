"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { sendSign } from "@/lib/agreement/answer";
import { requestOf } from "@/lib/agreement/page-state";
import { agreementPaths } from "@/lib/agreement/signed";
import { CustomerPage, type CustomerPageProps, type End } from "./customer-page";

/**
 * The customer's page on the shop's own device: Sign goes through the staff
 * member who is signed in there, and when it is over the device goes back.
 */
export function StaffAgreementPage({
  slug,
  orderId,
  pageKey,
  ...page
}: Omit<CustomerPageProps, "onSign" | "ending" | "signInAgain"> & {
  slug: string;
  orderId: string;
  /** One for this page, the same on every try: twice sent is signed once. */
  pageKey: string;
}) {
  const paths = agreementPaths(slug, orderId);
  return (
    <CustomerPage
      {...page}
      onSign={async (state) => {
        const answer = await sendSign(JSON.stringify({ shop: slug, ...requestOf(state, orderId, pageKey) }));
        // The filled page's place in the browser's history is the thank-you page's from here on.
        if (answer.kind === "signed") window.history.replaceState(null, "", paths.thanks(answer.id));
        return answer;
      }}
      signInAgain={<SignInAgain />}
      ending={(end) => (
        <Ending
          end={end.kind}
          to={end.kind === "signed" && end.toCheck ? paths.check(end.id) : paths.order}
        />
      )}
    />
  );
}

/** A new tab, so that the filled page stays. */
function SignInAgain() {
  const t = useTranslations("AgreementPage.said");
  return (
    <Button
      type="button"
      variant="outline"
      className="h-12 text-base"
      onClick={() => window.open("/login", "_blank", "noopener")}
    >
      {t("signIn")}
    </Button>
  );
}

/** "Please give the device back." No detail of the customer stands here. */
export function Ending({ end, to }: { end: End["kind"]; to: string }) {
  const t = useTranslations("AgreementPage.end");
  const changed = end === "order_changed" || end === "hold_expired";
  // The filled page's own data still stands in the document's scripts (they
  // have run): it goes too. No page is loaded for it, so the thanks also
  // come when the connection drops after Sign.
  useEffect(() => {
    for (const script of document.querySelectorAll("script:not([src])")) script.remove();
  }, []);
  return (
    <div data-testid="agreement-end" data-end={end} className="flex min-h-[80svh] flex-col items-center justify-center gap-6 text-center">
      <div role="status">
        <h1 className="text-2xl font-semibold text-balance">
          {t(end === "signed" ? "signed" : changed ? "orderChanged" : "keyUsed")}
        </h1>
        {changed && <p className="mt-3 text-lg">{t("nothing")}</p>}
        {end === "hold_expired" && <p className="mt-3">{t("holdExpired")}</p>}
      </div>
      <Button
        type="button"
        data-testid="staff-continue"
        className="h-14 px-6 text-lg"
        onClick={() => window.location.replace(to)}
      >
        {t("continue")}
      </Button>
    </div>
  );
}
