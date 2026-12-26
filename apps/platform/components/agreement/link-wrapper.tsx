"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { sendSign } from "@/lib/agreement/answer";
import { LINK_PATH, LINK_SIGN_PATH, READ_PATH } from "@/lib/agreement/link";
import { signedPart } from "@/lib/agreement/page-state";
import { tokenInAddress } from "@/lib/join-address";
import { CustomerPage, type CustomerPageProps, type End } from "./customer-page";

/**
 * The customer's page on his own phone, by the link staff shared: the details
 * are empty, Sign goes by the link in the cookie, and there is no way on
 * from the end but to read again.
 */
export function LinkAgreementPage({
  link,
  pageKey,
  ...page
}: Omit<CustomerPageProps, "customer" | "onSign" | "ending" | "signInAgain"> & {
  /** Which link this page was opened with; not the link itself. */
  link: string;
  /** One for this page, the same on every try: twice sent is signed once. */
  pageKey: string;
}) {
  return (
    <CustomerPage
      {...page}
      customer={{}}
      onSign={async (state) => {
        const answer = await sendSign(JSON.stringify({ link, ...signedPart(state, pageKey) }), undefined, LINK_SIGN_PATH);
        // Reload and Back then open the start page, which says the same.
        if (answer.kind === "signed") window.history.replaceState(null, "", LINK_PATH);
        return answer;
      }}
      signInAgain={null}
      ending={(end) => <LinkEnding end={end.kind} />}
    />
  );
}

export function LinkEnding({ end }: { end: End["kind"] }) {
  const t = useTranslations("AgreementPage.link");
  const changed = end === "order_changed" || end === "hold_expired";
  // As on the shop's device: the filled page's own data goes from the document too.
  useEffect(() => {
    for (const script of document.querySelectorAll("script:not([src])")) script.remove();
  }, []);
  // After signing the address is the start page's, so a link opened in this tab
  // changes only the part after the #: the start page has to take it from there.
  useEffect(() => {
    const again = () => {
      if (tokenInAddress(window.location)) window.location.reload();
    };
    window.addEventListener("hashchange", again);
    return () => window.removeEventListener("hashchange", again);
  }, []);
  return (
    <div data-testid="agreement-end" data-end={end} className="flex min-h-[80svh] flex-col items-center justify-center gap-6 text-center">
      <div role="status">
        <h1 className="text-2xl font-semibold text-balance">
          {t(end === "signed" ? "signed" : changed ? "changed" : end === "key_used" ? "keyUsed" : "over")}
        </h1>
        {changed && <p className="mt-3 text-lg">{t("nothing")}</p>}
        {(end === "key_used" || end === "over") && <p className="mt-3 text-lg">{t("askShop")}</p>}
      </div>
      {changed && (
        <Button type="button" className="h-14 px-6 text-lg" onClick={() => window.location.replace(READ_PATH)}>
          {t("readAgain")}
        </Button>
      )}
    </div>
  );
}
