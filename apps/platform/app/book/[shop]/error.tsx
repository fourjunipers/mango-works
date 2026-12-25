"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

export default function BookError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("Book");
  useEffect(() => void Sentry.captureException(error), [error]);
  return (
    <div className="space-y-4 py-16 text-center">
      <p>{t("broken")}</p>
      <Button className="h-11 px-5" onClick={reset}>
        {t("again")}
      </Button>
    </div>
  );
}
