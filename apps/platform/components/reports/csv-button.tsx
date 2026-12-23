"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import { fetchCsv, type CsvAnswer } from "@/lib/csv-download";

/**
 * Fetches the CSV and saves it only when it is whole. A link would save
 * whatever came: a sign-in page, or a file cut off on the way.
 */
export function CsvButton({ href }: { href: string }) {
  const t = useTranslations("Reports.csv");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<CsvAnswer | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setAnswer(null);
    const got = await fetchCsv(href);
    if (got.kind === "ready") {
      const url = URL.createObjectURL(got.file);
      const link = document.createElement("a");
      link.href = url;
      link.download = got.name;
      link.click();
      // The browser has taken the file once this task is over.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    setBusy(false);
    setAnswer(got);
  };
  return (
    <div className="space-y-2 print:hidden">
      <Button
        type="button"
        variant="outline"
        className="h-11 px-4"
        disabled={busy}
        focusableWhenDisabled
        onClick={() => void run()}
      >
        <Download aria-hidden />
        {t(busy ? "working" : "button")}
      </Button>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {answer?.kind === "ready" && t("done", { count: answer.rows })}
      </p>
      {answer && answer.kind !== "ready" && (
        <FocusedAlert
          answer={answer}
          className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {t(answer.kind)}
        </FocusedAlert>
      )}
    </div>
  );
}
