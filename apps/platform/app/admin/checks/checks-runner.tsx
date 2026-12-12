"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import type { LiveChecksAnswer } from "@mango/db/smoke";
import { Button } from "@/components/ui/button";
import { runChecksAction } from "./actions";

/** The button, and each check's result once it has run. */
export function ChecksRunner() {
  const t = useTranslations("AdminChecks");
  const [answer, run, pending] = useActionState(runChecksAction, null);
  return (
    <div className="space-y-4">
      <form action={run}>
        <Button type="submit" disabled={pending}>
          {pending ? t("running") : t("run")}
        </Button>
      </form>
      {answer && <CheckResults answer={answer} />}
    </div>
  );
}

const KNOWN = new Set([
  "no_token",
  "anon_read",
  "timeout_anon",
  "timeout_authenticated",
  "timeout_service_role",
  "price_writer_refused",
]);

export function CheckResults({ answer }: { answer: LiveChecksAnswer }) {
  const t = useTranslations("AdminChecks");
  if (!answer.ran)
    return <p role="status" className="text-sm">{t("notRun")}</p>;
  const failed = answer.results.filter((r) => !r.pass).length;
  return (
    <div className="space-y-3">
      <p role="status" className="text-sm font-medium">
        {failed === 0
          ? t("allPassed", { count: answer.results.length })
          : t("someFailed", { count: failed })}
      </p>
      <ul className="divide-y rounded-lg border bg-card">
        {answer.results.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline gap-x-3 p-3 text-sm">
            <span
              className={
                r.pass
                  ? "font-semibold text-emerald-700"
                  : "font-semibold text-red-700"
              }
            >
              {r.pass ? t("pass") : t("fail")}
            </span>
            <span className="min-w-0 flex-1">
              {KNOWN.has(r.id) ? t(`checks.${r.id}` as "checks.no_token") : r.id}
            </span>
            <code className="text-xs text-muted-foreground">{r.detail}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}
