"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Notice } from "./notice";
import { Button } from "@/components/ui/button";
import { JOIN_PATH } from "@/lib/join";
import {
  clearTokenFromAddress,
  providerAnswerInAddress,
  reopenWithoutToken,
  tokenInAddress,
} from "@/lib/join-address";
import { keepLink } from "./actions";

/**
 * Moves the token from the address into its cookie, then clears the address.
 * Until that is done everything inside is off: a sign-in would leave the page
 * and lose the token. Once it is kept the page is opened again without it,
 * and the server draws the invitation from the cookie. If keeping it fails,
 * the address still has it, and "Try again" is offered. A sign-in provider's
 * answer after the # is no link: the page is opened again without it, and the
 * link kept before stays.
 */
export function LinkKeeper({
  hasLink,
  children,
}: {
  /** The request came with a token in its cookie. */
  hasLink: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("Join");
  const [step, setStep] = useState<"looking" | "failed" | "cut" | "ready">("looking");

  const look = useCallback(async () => {
    if (providerAnswerInAddress(window.location))
      return reopenWithoutToken(window.location.pathname + window.location.search);
    const token = tokenInAddress(window.location);
    if (!token) return setStep("ready");
    setStep("looking");
    const data = new FormData();
    data.set("token", token);
    let ok: boolean;
    try {
      ({ ok } = await keepLink(data));
    } catch {
      return setStep("failed");
    }
    clearTokenFromAddress(JOIN_PATH);
    if (ok) reopenWithoutToken(JOIN_PATH);
    else setStep("cut");
  }, []);

  useEffect(() => {
    // The browser is the outside system read here, once and on each new link
    // opened in this tab (only the part after # changes, so nothing reloads).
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
        <Notice alert>{t("openFailed")}</Notice>
        <Button type="button" className="h-11 w-full" onClick={() => void look()}>
          {t("tryAgain")}
        </Button>
      </div>
    );
  if (step === "cut") return <Notice alert>{t("noLonger")}</Notice>;
  if (step === "ready" && !hasLink) return <Notice>{t("openAgain")}</Notice>;
  return (
    <fieldset disabled={step !== "ready"} className="min-w-0 space-y-6">
      {children}
    </fieldset>
  );
}
