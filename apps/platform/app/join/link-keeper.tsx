"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition, type ReactNode } from "react";
import { Notice } from "./notice";
import { Button } from "@/components/ui/button";
import { JOIN_PATH } from "@/lib/join";
import { clearTokenFromAddress, tokenInAddress } from "@/lib/join-address";
import { keepLink } from "./actions";

/**
 * Moves the token from the address into its cookie, then clears the address.
 * Until that is done everything inside is off: a sign-in would leave the page
 * and lose the token. If keeping it fails, the address still has it, and
 * "Try again" is offered.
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
  const router = useRouter();
  const [step, setStep] = useState<"looking" | "failed" | "cut" | "ready">("looking");
  const [, startTransition] = useTransition();

  const look = useCallback(async () => {
    const token = tokenInAddress(window.location);
    if (!token) return setStep("ready");
    setStep("looking");
    const data = new FormData();
    data.set("token", token);
    try {
      const { ok } = await keepLink(data);
      clearTokenFromAddress(JOIN_PATH);
      if (!ok) return setStep("cut");
    } catch {
      return setStep("failed");
    }
    // Together: the page as the server draws it with the cookie, and the end
    // of the wait, so nothing in between is shown.
    startTransition(() => {
      router.refresh();
      setStep("ready");
    });
  }, [router]);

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
