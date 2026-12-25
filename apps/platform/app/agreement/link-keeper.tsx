"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Notice } from "@/app/join/notice";
import { Button } from "@/components/ui/button";
import { LINK_PATH } from "@/lib/agreement/link";
import { clearTokenFromAddress, reopenWithoutToken, tokenInAddress } from "@/lib/join-address";
import { keepAgreementLink } from "./actions";

/**
 * Moves the link's secret from the address into its cookie, clears the
 * address, and opens the page again without it: the invitation's way
 * (app/join/link-keeper.tsx). If keeping it fails, the address still has it.
 */
export function LinkKeeper({ hasLink, children }: { hasLink: boolean; children: ReactNode }) {
  const t = useTranslations("AgreementLink");
  const [step, setStep] = useState<"looking" | "failed" | "cut" | "ready">("looking");

  const look = useCallback(async () => {
    const secret = tokenInAddress(window.location);
    if (!secret) return setStep("ready");
    setStep("looking");
    const data = new FormData();
    data.set("link", secret);
    let ok: boolean;
    try {
      ({ ok } = await keepAgreementLink(data));
    } catch {
      return setStep("failed");
    }
    clearTokenFromAddress(LINK_PATH);
    if (ok) reopenWithoutToken(LINK_PATH);
    else setStep("cut");
  }, []);

  useEffect(() => {
    // The browser's address is read here, once and on each new link opened in
    // this tab (only the part after # changes, so nothing reloads).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void look();
    const again = () => {
      if (tokenInAddress(window.location)) void look();
    };
    window.addEventListener("hashchange", again);
    return () => window.removeEventListener("hashchange", again);
  }, [look]);

  if (step === "failed")
    return (
      <div className="space-y-4">
        <Notice alert>{t("failed")}</Notice>
        <Button type="button" className="h-12 w-full text-base" onClick={() => void look()}>
          {t("tryAgain")}
        </Button>
      </div>
    );
  if (step === "cut") return <Notice alert>{t("cut")}</Notice>;
  if (step === "looking") return <p className="text-muted-foreground">{t("opening")}</p>;
  return hasLink ? children : <Notice>{t("openAgain")}</Notice>;
}
