"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { checkPaymentsAction, settleRedLineAction, type SettleAnswer } from "@/app/[tenant]/payments/actions";
import { FocusedAlert } from "@/components/focused-alert";
import { Chip, type Tone } from "@/components/order/bits";
import { orderFormat } from "@/components/order/format";
import { Button } from "@/components/ui/button";
import { answered } from "@/lib/no-answer";
import type { CheckAnswer } from "@/lib/payments/order";
import type { RedLine, ShownPage, Stands } from "@/lib/payments/shown";
import { LetHoldGo } from "./keep-from-hold";

const TONES: Record<Stands, Tone> = {
  waiting: "info",
  checking: "highlight",
  paid: "ok",
  refunded: "neutral",
  charged_back: "highlight",
  held: "ok",
  taken: "ok",
  ended: "neutral",
};

/**
 * One line for each page, "Check now", and the red lines. `pages` null: they
 * couldn't be read. A canceled order whose card hold still stands says so,
 * with "Let go": a cancel lets no hold go.
 */
export function PaymentLines({
  slug,
  orderId,
  timeZone,
  pages,
  redLines,
  askManager = false,
  canceled = false,
}: {
  slug: string;
  orderId: string;
  timeZone: string;
  pages: ShownPage[] | null;
  redLines: RedLine[];
  /** Something needs a manager, and this member isn't one. */
  askManager?: boolean;
  /** The order is canceled. */
  canceled?: boolean;
}) {
  const t = useTranslations("OnlinePayments");
  const locale = useLocale();
  // Kept here: the line itself changes as soon as the hold is let go.
  const [going, setGoing] = useState<ShownPage | null>(null);
  return (
    <section aria-label={t("title")} data-testid="order-payments" className="mb-4 flex flex-col gap-3 text-sm">
      {pages?.length !== 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {pages ? (
            <ul className="flex min-w-0 flex-col gap-1.5">
              {pages.map((page) => {
                const f = orderFormat(locale, page.currency, timeZone);
                if (canceled && page.kind === "hold" && page.stands === "held")
                  return (
                    <li key={page.id} data-stands="held" data-still-held className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-semibold">{t("stillHeld", { amount: f.money(page.amount) })}</span>
                      <Button type="button" variant="outline" className="h-11 px-3" onClick={() => setGoing(page)}>
                        {t("letGo")}
                      </Button>
                    </li>
                  );
                return (
                  <li key={page.id} data-stands={page.stands} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{t(`kind.${page.kind}`)}</span>
                    {/* What was asked for. How much arrived the order's own figures say. */}
                    {(page.stands === "waiting" || page.stands === "checking") && (
                      <span className="tabular-nums">{f.money(page.amount)}</span>
                    )}
                    <Chip tone={TONES[page.stands]}>{t(`stands.${page.stands}`)}</Chip>
                    {page.stands === "waiting" && (
                      <span className="text-muted-foreground">{t("until", { time: f.time(page.closesAt) })}</span>
                    )}
                    {page.stands === "checking" && <span className="font-medium">{t("notAgain")}</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>{t("unread")}</p>
          )}
          <CheckNow slug={slug} orderId={orderId} />
        </div>
      )}
      {askManager && <p className="font-medium text-destructive">{t("askManager")}</p>}
      {redLines.length > 0 && (
        <ul className="flex flex-col gap-3" data-testid="payment-red-lines">
          {redLines.map((line) => (
            <RedLineItem key={line.id} slug={slug} line={line} timeZone={timeZone} />
          ))}
        </ul>
      )}
      {going && (
        <LetHoldGo
          open
          slug={slug}
          orderId={orderId}
          hold={{ ...going, step: going.step ?? null }}
          timeZone={timeZone}
          onClose={() => setGoing(null)}
        />
      )}
    </section>
  );
}

function CheckNow({ slug, orderId }: { slug: string; orderId: string }) {
  const t = useTranslations("OnlinePayments.check");
  const router = useRouter();
  const [answer, setAnswer] = useState<CheckAnswer | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        type="button"
        variant="outline"
        className="h-11 px-3"
        disabled={pending}
        focusableWhenDisabled
        onClick={() => {
          if (pending) return;
          start(async () => {
            setAnswer(
              await answered<CheckAnswer>(() => checkPaymentsAction(slug, orderId), { ok: false, reason: "no_answer" }),
            );
            router.refresh();
          });
        }}
      >
        {t(pending ? "working" : "button")}
      </Button>
      {answer?.ok && !pending && <span role="status">{t("done")}</span>}
      {answer && !answer.ok && !pending && (
        <FocusedAlert answer={answer} className="text-destructive">
          {t(`refused.${answer.reason}`)}
        </FocusedAlert>
      )}
    </div>
  );
}

function RedLineItem({ slug, line, timeZone }: { slug: string; line: RedLine; timeZone: string }) {
  const t = useTranslations("OnlinePayments");
  const f = orderFormat(useLocale(), line.currency, timeZone);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<SettleAnswer | { ok: false; reason: "no_answer" } | null>(null);
  const [pending, start] = useTransition();
  const known = t.has(`red.${line.what}` as never);
  const noteId = `red-line-${line.id}`;
  return (
    <li data-what={line.what}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 text-destructive">
          {line.amount !== null && <span className="font-semibold tabular-nums">{f.money(line.amount)} </span>}
          {t((known ? `red.${line.what}` : "red.other") as "red.other")}
          {line.answer_by && ` ${t("answerBy", { time: f.when(line.answer_by) })}`}
        </p>
        {!open && (
          <Button type="button" variant="outline" className="h-11 px-3" onClick={() => setOpen(true)}>
            {t("settle.button")}
          </Button>
        )}
      </div>
      {open && (
        <form
          className="mt-1 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pending) return;
            const note = String(new FormData(e.currentTarget).get("note") ?? "");
            start(async () => {
              setAnswer(
                await answered<NonNullable<typeof answer>>(() => settleRedLineAction(slug, line.id, note), {
                  ok: false,
                  reason: "no_answer",
                }),
              );
              router.refresh();
            });
          }}
        >
          <label htmlFor={noteId} className="flex w-full max-w-sm flex-col gap-1">
            <span>{t("settle.note")}</span>
            <input
              id={noteId}
              name="note"
              maxLength={2000}
              autoFocus
              className="h-11 rounded-md border bg-card px-3 text-base"
            />
          </label>
          <Button type="submit" className="h-11 px-3" disabled={pending} focusableWhenDisabled>
            {t(pending ? "settle.working" : "settle.save")}
          </Button>
          <Button type="button" variant="ghost" className="h-11 px-3" disabled={pending} onClick={() => setOpen(false)}>
            {t("settle.cancel")}
          </Button>
        </form>
      )}
      {answer && !answer.ok && !pending && (
        <FocusedAlert answer={answer} className="mt-1 text-destructive">
          {t(`settle.refused.${answer.reason}`)}
        </FocusedAlert>
      )}
    </li>
  );
}
