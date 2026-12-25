"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { askCardHoldAction, closeCardPageAction, readCardHoldAction } from "@/app/[tenant]/payments/actions";
import { FocusedAlert } from "@/components/focused-alert";
import { useOrderFormat } from "@/components/order/format";
import { OrderSheet } from "@/components/order/sheet";
import { Button, buttonVariants } from "@/components/ui/button";
import { answered } from "@/lib/no-answer";
import type { HoldAsked, HoldPage, HoldRead, PageClosed } from "@/lib/payments/hold-shown";

/** Our own books every 3 seconds; the provider itself every 20. */
const BOOKS_MS = 3_000;
const PROVIDER_MS = 20_000;
/** A read that takes longer counts as lost: the next one comes. */
const READ_WITHIN_MS = 15_000;

type OpenPage = Extract<HoldAsked, { ok: true }>;
type Refused = Extract<HoldAsked, { ok: false }>["reason"];

/** What the window shows. */
export type HoldFace =
  | { face: "opening" }
  | { face: "waiting"; page: OpenPage; checking: boolean }
  | { face: "held"; amount: number; endsAt: string | null }
  | { face: "closed" }
  | { face: "refused"; reason: Refused };

/** What a read of our books makes of a page that is open. */
export function faceOf(page: OpenPage, now: HoldPage): HoldFace {
  switch (now.stands) {
    case "held":
      return { face: "held", amount: now.amount, endsAt: now.endsAt };
    case "waiting":
      return { face: "waiting", page, checking: false };
    // Also a page whose time is up and that nobody has asked about since.
    case "checking":
      return { face: "waiting", page, checking: true };
    // Closed; or held and settled elsewhere meanwhile. Either way nothing is held.
    default:
      return { face: "closed" };
  }
}

/**
 * "Hold on card": the QR code of the card page over the deposit, and what
 * became of it. Closed with its cross while waiting, the page stays open for
 * the customer. `onCash` comes only once nobody can give a card any more.
 */
export function CardHoldWindow({
  open,
  onClose,
  ...rest
}: {
  open: boolean;
  slug: string;
  orderId: string;
  /** The order's currency. */
  currency: string;
  timeZone: string;
  onClose: () => void;
  /** "Take cash instead", the card page being closed. */
  onCash: () => void;
}) {
  const t = useTranslations("CardHold");
  return (
    <OrderSheet open={open} onClose={onClose} title={t("title")}>
      <Asking {...rest} onClose={onClose} />
    </OrderSheet>
  );
}

function Asking({
  slug,
  orderId,
  currency,
  timeZone,
  onClose,
  onCash,
}: Omit<Parameters<typeof CardHoldWindow>[0], "open">) {
  const router = useRouter();
  const [face, setFace] = useState<HoldFace>({ face: "opening" });
  const [busy, setBusy] = useState<"check" | "cash" | null>(null);
  const [trouble, setTrouble] = useState<{ reason: Refused } | null>(null);
  const here = useRef(true);
  const asked = useRef(false);

  const ask = useCallback(async () => {
    setTrouble(null);
    setFace({ face: "opening" });
    const answer = await answered<HoldAsked>(() => askCardHoldAction(slug, orderId), { ok: false, reason: "no_answer" });
    if (!here.current) return;
    if (answer.ok) return setFace({ face: "waiting", page: answer, checking: false });
    // Held a moment ago, by a page this window doesn't know: the books say until when.
    if (answer.reason === "already_paid" && answer.pageId) {
      const read = await answered<HoldRead>(() => readCardHoldAction(slug, orderId, answer.pageId!, false), {
        ok: false,
        reason: "no_answer",
      });
      if (!here.current) return;
      if (read.ok && read.page.stands === "held")
        return setFace({ face: "held", amount: read.page.amount, endsAt: read.page.endsAt });
    }
    setFace({ face: "refused", reason: answer.reason });
  }, [slug, orderId]);

  useEffect(() => {
    here.current = true;
    if (!asked.current) {
      asked.current = true;
      void ask();
    }
    return () => {
      here.current = false;
    };
  }, [ask]);

  /** Null: no answer, and what is shown stays as it is. */
  const read = useCallback(
    async (page: OpenPage, provider: boolean) => {
      const answer = await answered<HoldRead>(
        () => readCardHoldAction(slug, orderId, page.pageId, provider),
        { ok: false, reason: "no_answer" },
        READ_WITHIN_MS,
      );
      if (!here.current) return null;
      // A face that is settled is never taken back by an older read.
      if (answer.ok) setFace((old) => (old.face === "waiting" ? faceOf(page, answer.page) : old));
      return answer;
    },
    [slug, orderId],
  );

  const waiting = face.face === "waiting" ? face.page : null;
  useEffect(() => {
    if (!waiting) return;
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    let provider = Date.now();
    const next = () => {
      timer = setTimeout(async () => {
        const due = Date.now() - provider >= PROVIDER_MS;
        if (due) provider = Date.now();
        await read(waiting, due);
        if (!over) next();
      }, BOOKS_MS);
    };
    next();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [waiting, read]);

  // The order's page behind the window shows it too.
  const settled = face.face === "held" || face.face === "closed";
  useEffect(() => {
    if (settled) router.refresh();
  }, [settled, router]);

  async function check() {
    if (!waiting || busy) return;
    setBusy("check");
    setTrouble(null);
    const answer = await read(waiting, true);
    if (!here.current) return;
    setBusy(null);
    if (answer && !answer.ok) setTrouble({ reason: answer.reason });
    else if (answer?.ok && answer.trouble) {
      const { trouble: why } = answer;
      setTrouble({ reason: why === "try_again" || why === "failed" || why === "not_allowed" ? why : "no_answer" });
    }
  }

  async function cash() {
    if (face.face === "closed") return onCash();
    if (!waiting || busy) return;
    setBusy("cash");
    setTrouble(null);
    const answer = await answered<PageClosed>(() => closeCardPageAction(slug, orderId, waiting.pageId), {
      ok: false,
      reason: "no_answer",
    });
    if (!here.current) return;
    setBusy(null);
    if (answer.ok) return onCash();
    // The customer was quicker: the books know it, and no cash window opens.
    if (answer.reason === "already_paid") return void (await read(waiting, false));
    setTrouble({ reason: answer.reason });
  }

  return (
    <CardHoldFace
      face={face}
      currency={currency}
      timeZone={timeZone}
      busy={busy}
      trouble={trouble}
      onCheck={() => void check()}
      onCash={() => void cash()}
      onAsk={() => void ask()}
      onDone={onClose}
    />
  );
}

const wide = "h-12 w-full sm:w-auto";

export function CardHoldFace({
  face,
  currency,
  timeZone,
  busy,
  trouble,
  onCheck,
  onCash,
  onAsk,
  onDone,
}: {
  face: HoldFace;
  currency: string;
  timeZone: string;
  busy: "check" | "cash" | null;
  trouble: { reason: Refused } | null;
  onCheck: () => void;
  onCash: () => void;
  onAsk: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("CardHold");
  const f = useOrderFormat(currency, timeZone);
  const said = (reason: Refused) =>
    t(`refused.${reason in REFUSED ? (reason as keyof typeof REFUSED) : "failed"}`);
  const cash = (
    <Button type="button" variant="outline" className={wide} disabled={busy !== null} focusableWhenDisabled onClick={onCash}>
      {t(busy === "cash" ? "cashWorking" : "cash")}
    </Button>
  );
  switch (face.face) {
    case "opening":
      return <p role="status">{t("opening")}</p>;
    case "waiting": {
      const { page, checking } = face;
      return (
        <div className="flex flex-col items-center gap-3 text-center" data-testid="card-hold" data-face="waiting">
          <p className="text-lg font-semibold">{t("ask", { amount: f.money(page.amount) })}</p>
          <div
            role="img"
            aria-label={t("qr")}
            className="w-full max-w-60 rounded-lg bg-white p-2 [&_svg]:h-auto [&_svg]:w-full"
            dangerouslySetInnerHTML={{ __html: page.qr }}
          />
          <p className="text-sm">{t("scan")}</p>
          <p className="text-sm text-muted-foreground">{t("notCharged", { time: f.time(page.closesAt) })}</p>
          <p role="status" className="font-medium">
            {t(checking ? "checking" : "waiting")}
          </p>
          {trouble && (
            <FocusedAlert answer={trouble} className="text-sm text-destructive">
              {said(trouble.reason)}
            </FocusedAlert>
          )}
          <div className="mt-2 flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-center">
            <a
              href={page.address}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "outline", className: wide })}
            >
              {t("tablet")}
            </a>
            <Button type="button" variant="outline" className={wide} disabled={busy !== null} focusableWhenDisabled onClick={onCheck}>
              {t(busy === "check" ? "checkWorking" : "check")}
            </Button>
            {cash}
          </div>
        </div>
      );
    }
    case "held":
      return (
        <div className="flex flex-col gap-4" data-testid="card-hold" data-face="held">
          <p role="status" className="rounded-lg bg-leaf-soft px-3 py-4 text-center text-lg font-semibold text-leaf">
            {face.endsAt
              ? t("held", { amount: f.money(face.amount), time: f.when(face.endsAt) })
              : t("heldNoEnd", { amount: f.money(face.amount) })}
          </p>
          <Button type="button" className="h-12" onClick={onDone}>
            {t("done")}
          </Button>
        </div>
      );
    case "closed":
      return (
        <div className="flex flex-col gap-4" data-testid="card-hold" data-face="closed">
          <p role="status" className="font-medium">
            {t("closed")}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            {cash}
            <Button type="button" className={wide} onClick={onAsk}>
              {t("again")}
            </Button>
          </div>
        </div>
      );
    case "refused":
      return (
        <div className="flex flex-col gap-4" data-testid="card-hold" data-face="refused">
          <FocusedAlert answer={face} className="text-destructive">
            {said(face.reason)}
          </FocusedAlert>
          {(face.reason === "no_answer" || face.reason === "try_again" || face.reason === "being_paid") && (
            <Button type="button" className={wide} onClick={onAsk}>
              {t("again")}
            </Button>
          )}
        </div>
      );
  }
}

/** The refusals with a sentence of their own; every other one reads "failed". */
const REFUSED = {
  not_allowed: 1,
  nothing_to_pay: 1,
  order_closed: 1,
  no_account: 1,
  being_paid: 1,
  no_answer: 1,
  try_again: 1,
  failed: 1,
} as const;
