"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { TriangleAlert } from "lucide-react";
import { setCustomerFlag } from "@/app/[tenant]/customers/actions";
import { describedBy, Field, inputClass } from "@/components/form";
import { OrderSheet } from "@/components/order/sheet";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import type { CustomerFlag, CustomerRefusal } from "@/lib/customers";
import { personIn } from "@/lib/member-name";
import { answered } from "@/lib/no-answer";
import { formatInstant } from "@/lib/shop-time";
import { cn } from "@/lib/utils";
import { CustomerRefusalMessage } from "./refusal";

const lost: CustomerRefusal = { ok: false, reason: "no_answer" };

/** "Do not rent" with its reason, who set it and when: what everyone sees. */
export function FlagNotice({ flag, timeZone }: { flag: CustomerFlag; timeZone: string }) {
  const t = useTranslations("Customers");
  const locale = useLocale();
  // Only a person sets it: one without a name reads "No name yet".
  const name = usePersonName()(personIn(flag.by, true)) ?? "";
  if (!flag.do_not_rent) return null;
  const when = flag.at ? formatInstant(new Date(flag.at), timeZone, locale) : "";
  return (
    <div
      role="note"
      aria-label={t("doNotRent")}
      data-testid="flag-notice"
      className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm sm:p-4"
    >
      <p className="flex items-center gap-2 font-semibold text-destructive">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        {t("doNotRent")}
      </p>
      <p className="mt-1 break-words whitespace-pre-line">{flag.reason}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("flag.setBy", { name, when })}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{t("flag.explain")}</p>
    </div>
  );
}

/**
 * Setting "Do not rent" with a reason, changing the reason and clearing it:
 * owners and managers only (the page draws it for nobody else, and the
 * action and the database refuse anyone else).
 */
export function FlagActions({
  slug,
  customerId,
  updatedAt,
  flag,
}: {
  slug: string;
  customerId: string;
  /** The row's updated_at as the database sent it: text, never a Date. */
  updatedAt: string;
  flag: CustomerFlag;
}) {
  const t = useTranslations("Customers");
  const router = useRouter();
  const [open, setOpen] = useState<"set" | "clear" | null>(null);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<"reasonNeeded" | "reasonTooLong" | null>(null);
  const [refusal, setRefusal] = useState<CustomerRefusal | null>(null);
  const [pending, start] = useTransition();

  const show = (kind: "set" | "clear") => {
    setReason(flag.reason ?? "");
    setProblem(null);
    setRefusal(null);
    setOpen(kind);
  };
  const send = (on: boolean) => {
    const length = [...reason.trim()].length;
    const wrong = !on ? null : length === 0 ? "reasonNeeded" : length > 500 ? "reasonTooLong" : null;
    setProblem(wrong);
    setRefusal(null);
    if (wrong) {
      document.getElementById("flag-reason")?.focus();
      return;
    }
    start(async () => {
      const answer = await answered(
        () => setCustomerFlag(slug, customerId, { on, reason, expectedUpdatedAt: updatedAt }),
        lost,
      );
      if (!answer.ok) {
        setRefusal(answer);
        return;
      }
      setOpen(null);
      router.refresh();
    });
  };
  const error = problem ? t(`flag.${problem}`) : undefined;
  const refused = refusal && (
    <CustomerRefusalMessage
      refusal={refusal}
      slug={slug}
      onReload={() => {
        setRefusal(null);
        start(() => router.refresh());
      }}
    />
  );

  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" className="h-11" onClick={() => show("set")}>
        {t(flag.do_not_rent ? "flag.change" : "flag.set")}
      </Button>
      {flag.do_not_rent && (
        <Button type="button" variant="outline" className="h-11" onClick={() => show("clear")}>
          {t("flag.clear")}
        </Button>
      )}
      <OrderSheet
        open={open !== null}
        onClose={() => setOpen(null)}
        title={t(open === "clear" ? "flag.clear" : flag.do_not_rent ? "flag.change" : "flag.set")}
      >
        <form
          noValidate
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            send(open === "set");
          }}
        >
          {open === "clear" ? (
            <p className="text-sm">{t("flag.confirmClear")}</p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{t("flag.explain")}</p>
              <Field
                id="flag-reason"
                label={t("flag.reason")}
                help={t("flag.reasonHelp")}
                error={error}
              >
                <textarea
                  id="flag-reason"
                  rows={3}
                  value={reason}
                  aria-required
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy("flag-reason", { help: true, error })}
                  className={cn(inputClass, "h-auto py-2")}
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>
            </>
          )}
          {refused}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" className="h-11" onClick={() => setOpen(null)}>
              {t("form.cancel")}
            </Button>
            <Button type="submit" className="h-11" disabled={pending}>
              {t(open === "clear" ? "flag.clear" : "flag.save")}
            </Button>
          </div>
        </form>
      </OrderSheet>
    </div>
  );
}
