"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import type { CashPreview } from "@/lib/cash-close";
import { outcomeOf, type Notice, type RecordAnswer } from "@/lib/cash-requests";
import type { CashAnswer } from "@/lib/cash-save";
import type { Person } from "@/lib/cash-view";
import type { Role } from "@/lib/roles";
import { useReadAgain } from "@/lib/use-read-again";
import { bigButton, useCashText } from "./bits";
import { CollectForm, ExpenseForm, ReasonForm } from "./entry-forms";

type Done = Notice | "voided" | "reopened";
const Say = createContext<(done: Done, at?: string) => void>(() => {});

/** What was just done, said once above the figures. */
export function CashNotices({
  currency,
  timezone,
  children,
}: {
  currency: string;
  timezone: string;
  children: ReactNode;
}) {
  const [text, setText] = useState("");
  const t = useTranslations("Cash.done");
  const { time } = useCashText(currency, timezone);
  const say = (done: Done, at?: string) =>
    setText(t(done, { time: at ? time(at) : "" }));
  return (
    <Say value={say}>
      <div role="status" data-testid="cash-notice">
        {text && (
          <p className="mb-4 rounded-md border bg-leaf-soft p-3 text-sm text-leaf">
            {text}
          </p>
        )}
      </div>
      {children}
    </Say>
  );
}

/** "Cash paid out" and "Collect cash", with "Close the day" above them. */
export function RecordButtons({
  slug,
  locationId,
  preview,
  role,
  me,
  people,
  children,
}: {
  slug: string;
  locationId: string;
  preview: CashPreview;
  role: Role;
  me: string;
  people: Person[];
  children?: ReactNode;
}) {
  const t = useTranslations("Cash.actions");
  const router = useRouter();
  const say = useContext(Say);
  const [open, setOpen] = useState<"expense" | "collect" | null>(null);
  const readAgain = useReadAgain();
  const close = () => {
    setOpen(null);
    readAgain.ifOld();
  };
  const done = (answer: RecordAnswer) => {
    const next = outcomeOf(answer);
    if (!answer.ok) readAgain.later();
    if (next.close) close();
    if (next.notice && answer.ok) say(next.notice, answer.at);
    if (next.refresh) readAgain.now();
  };
  const form = { slug, locationId, me, people, onClose: close, onDone: done };
  return (
    <div className="space-y-2">
      {children}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
        <Button
          type="button"
          variant="outline"
          className={bigButton}
          onClick={() => setOpen("expense")}
        >
          {t("expense")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className={bigButton}
          onClick={() => {
            setOpen("collect");
            // A colleague may have recorded this money on another phone.
            router.refresh();
          }}
        >
          {t("collect")}
        </Button>
      </div>
      <OrderSheet
        open={open === "expense"}
        onClose={close}
        title={t("expense")}
      >
        <ExpenseForm currency={preview.currency} {...form} />
      </OrderSheet>
      <OrderSheet
        open={open === "collect"}
        onClose={close}
        title={t("collect")}
      >
        <CollectForm preview={preview} role={role} {...form} />
      </OrderSheet>
    </div>
  );
}

/** Void or reopen: a button that asks why. */
export function ReasonButton({
  slug,
  what,
  title,
  label,
  small,
}: {
  slug: string;
  what: { kind: "expense" | "collection" | "reopen"; id: string };
  title: string;
  label: string;
  small?: boolean;
}) {
  const router = useRouter();
  const say = useContext(Say);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant={small ? "ghost" : "outline"}
        className={small ? "-ml-3 h-11 px-3 underline" : `mt-2 ${bigButton}`}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <OrderSheet open={open} onClose={() => setOpen(false)} title={title}>
        <ReasonForm
          slug={slug}
          what={what}
          onClose={() => setOpen(false)}
          onDone={(answer: CashAnswer) => {
            if (answer.ok) {
              setOpen(false);
              say(what.kind === "reopen" ? "reopened" : "voided");
            }
            // Whatever the answer, someone else may have changed it.
            if (answer.ok || answer.reason !== "try_again") router.refresh();
          }}
        />
      </OrderSheet>
    </>
  );
}
