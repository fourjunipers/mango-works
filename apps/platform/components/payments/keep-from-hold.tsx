"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { holdStepAction, readCardHoldAction } from "@/app/[tenant]/payments/actions";
import { withdrawPaymentLinkAction } from "@/app/[tenant]/payments/link-actions";
import { FocusedAlert } from "@/components/focused-alert";
import { AmountField, Footer } from "@/components/order/dialog-bits";
import { useOrderFormat } from "@/components/order/format";
import { OrderSheet } from "@/components/order/sheet";
import { useSuggestedAmount } from "@/components/order/use-suggested-amount";
import { Button } from "@/components/ui/button";
import { parseMoney } from "@/lib/money";
import { answered } from "@/lib/no-answer";
import type { LinkStands } from "@/lib/payments/link-shown";
import type { HoldPage, HoldRead, StepAsked, StepWish } from "@/lib/payments/hold-shown";

/**
 * The end of a card hold by the shop's own wish, once: a part kept and the
 * rest let go, or all let go. "We don't know yet" is a state of its own:
 * then only the same step can be sent again, or the provider asked.
 */
type Step = { what: "keep" | "let_go"; amount: number };
type Refusal = Extract<StepAsked, { ok: false }>;

export type StepFace =
  | { face: "ask"; refused: Refusal | null; withdrawn?: "done" | "failed" }
  /**
   * `stillHeld`: "Check now" came back, and the hold still stands.
   * `refused`: sent again, and stopped before it got there; the first is as unknown as before.
   */
  | { face: "unknown"; step: Step; stillHeld?: boolean; refused?: Refusal }
  /** What was really done. `inBooks`: a part kept is in the ledger; until then it is only taken. */
  | { face: "done"; step: Step; inBooks?: boolean }
  | { face: "over"; reason: "hold_ended" | "already_taken" | "already_let_go" | "nothing_held" };

const OVER = ["hold_ended", "already_taken", "already_let_go", "nothing_held"] as const;
/** After these the step before is still unanswered, if it was. */
const TELLS_NOTHING = ["try_again", "failed", "not_allowed", "order_changed", "overpayment", "deposit_exceeded", "not_in_books", "page_open", "link_page_open"];

/** What an answer to `step` makes of the window. */
export function afterStep(before: StepFace, step: Step, answer: StepAsked): StepFace {
  if (answer.ok) return { face: "done", step: { what: answer.what, amount: answer.amount }, inBooks: answer.inBooks };
  const over = OVER.find((r) => r === answer.reason);
  if (over) return { face: "over", reason: over };
  if (answer.reason === "no_answer") return { face: "unknown", step };
  // Another tablet asked for something else, and that one isn't answered.
  if (answer.reason === "step_open" && answer.what && answer.amount)
    return { face: "ask", refused: answer };
  if (before.face === "unknown" && TELLS_NOTHING.includes(answer.reason)) return { face: "unknown", step: before.step, refused: answer };
  return { face: "ask", refused: answer };
}

/** What "Check now" makes of a step nobody has answered. */
export function afterLook(before: StepFace, read: HoldRead): StepFace {
  if (before.face !== "unknown") return before;
  const { step } = before;
  if (!read.ok || read.trouble) return { face: "unknown", step };
  const { stands, amount, taken, step: open } = read.page;
  if (stands === "held") {
    if (open?.what === step.what && open.amount === step.amount) return { face: "unknown", step, stillHeld: true };
    // It has ended, and the hold is untouched: it can be asked anew. Or another tablet did so already.
    return { face: "ask", refused: open ? { ok: false, reason: "step_open", ...open } : { ok: false, reason: "given_up" } };
  }
  if (stands === "taken")
    return step.what === "keep" && taken
      ? { face: "done", step: { what: "keep", amount: taken.amount }, inBooks: taken.inBooks }
      : { face: "over", reason: "already_taken" };
  if (stands === "ended")
    return step.what === "let_go"
      ? { face: "done", step: { what: "let_go", amount } }
      : { face: "over", reason: "hold_ended" };
  return { face: "unknown", step };
}

type Common = {
  open: boolean;
  slug: string;
  orderId: string;
  hold: Pick<HoldPage, "id" | "amount" | "currency" | "step">;
  timeZone: string;
  onClose: () => void;
};

function useStep(slug: string, orderId: string, hold: Common["hold"], what: Step["what"]) {
  const router = useRouter();
  const [face, setFace] = useState<StepFace>(() => firstFace(hold, what));
  const [pending, start] = useTransition();
  const send = (step: Step, wish: StepWish) => {
    if (pending) return;
    start(async () => {
      const answer = await answered<StepAsked>(() => holdStepAction(slug, wish), { ok: false, reason: "no_answer" });
      setFace((before) => afterStep(before, step, answer));
      router.refresh();
    });
  };
  /** Looks, and sends nothing. */
  const look = () => {
    if (pending) return;
    start(async () => {
      const read = await answered<HoldRead>(() => readCardHoldAction(slug, orderId, hold.id, true), {
        ok: false,
        reason: "no_answer",
      });
      setFace((before) => afterLook(before, read));
      router.refresh();
    });
  };
  /** The payment link's page is in the way: the link is withdrawn, its page closed, and Keep can be pressed again. */
  const withdraw = (linkId: string) => {
    if (pending) return;
    start(async () => {
      const done = await answered<LinkStands>(() => withdrawPaymentLinkAction(slug, linkId, true), { ok: false, reason: "no_answer" });
      setFace((before) => afterWithdraw(before, done.ok));
      router.refresh();
    });
  };
  return { face, pending, send, look, withdraw };
}

/** An unanswered step stays what it is; a form says how the withdrawing went. */
export function afterWithdraw(before: StepFace, ok: boolean): StepFace {
  if (before.face === "unknown") return ok ? { ...before, refused: undefined } : before;
  if (before.face !== "ask") return before;
  return ok ? { face: "ask", refused: null, withdrawn: "done" } : { ...before, withdrawn: "failed" };
}

/** Opened while a step is unanswered: that one is shown, not a new form. */
export function firstFace(hold: Common["hold"], what: Step["what"]): StepFace {
  if (!hold.step) return { face: "ask", refused: null };
  if (hold.step.what === what) return { face: "unknown", step: hold.step };
  return { face: "ask", refused: { ok: false, reason: "step_open", ...hold.step } };
}

export type OpenCharge = { id: string; label: string; left: number };

type Keeping = {
  /** What the ledger has left of the hold. */
  held: number;
  /** All that is open on the order, after its credit. */
  openTotal: number;
  /** Every open charge, one line each. */
  charges: OpenCharge[];
};

/** "Keep a part": for those who may refund; the database checks it again. */
export function KeepFromHold({ open, onClose, ...rest }: Common & Keeping) {
  const t = useTranslations("CardHold.keep");
  return (
    <OrderSheet open={open} onClose={onClose} title={t("title")}>
      <Keep {...rest} onClose={onClose} />
    </OrderSheet>
  );
}

function Keep({ slug, orderId, hold, held, openTotal, ...rest }: Omit<Common & Keeping, "open">) {
  const { face, pending, send, look, withdraw } = useStep(slug, orderId, hold, "keep");
  const [shown] = useState({ held, open: openTotal });
  // Refused because the order changed: the page was read again, and its numbers are true now.
  const seen = face.face === "ask" && face.refused ? { held, open: openTotal } : shown;
  const keep = (amount: number) =>
    send(
      { what: "keep", amount },
      { what: "keep", orderId, pageId: hold.id, amount, shown: face.face === "unknown" ? { held, open: openTotal } : seen },
    );
  return (
    <KeepFace
      {...rest}
      face={face}
      pending={pending}
      currency={hold.currency}
      held={seen.held}
      openTotal={seen.open}
      onKeep={keep}
      onLook={look}
      onWithdraw={withdraw}
    />
  );
}

export function KeepFace({
  face,
  pending,
  currency,
  timeZone,
  held,
  openTotal,
  charges,
  onKeep,
  onLook,
  onWithdraw,
  onClose,
}: {
  face: StepFace;
  pending: boolean;
  currency: string;
  timeZone: string;
  onKeep: (amount: number) => void;
  onLook: () => void;
  onWithdraw: (linkId: string) => void;
  onClose: () => void;
} & Keeping) {
  const t = useTranslations("CardHold.keep");
  const f = useOrderFormat(currency, timeZone);
  const most = Math.min(held, openTotal);
  const [typed, setTyped] = useSuggestedAmount(most, currency);
  const amount = parseMoney(typed, currency) ?? 0;
  const tooMuch = amount > most;

  if (face.face !== "ask") return <Settled face={face} held={held} {...{ currency, timeZone, pending, onLook, onWithdraw, onClose }} onAgain={onKeep} />;
  return (
    <form
      data-testid="keep-from-hold"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending && amount > 0 && !tooMuch) onKeep(amount);
      }}
    >
      {face.refused && <Problem refused={face.refused} {...{ currency, timeZone, pending, onWithdraw }} />}
      {face.withdrawn && (
        <FocusedAlert answer={face} className={`mb-3 ${face.withdrawn === "done" ? "font-medium" : "text-destructive"}`}>
          {t(face.withdrawn === "done" ? "linkWithdrawn" : "linkNotWithdrawn")}
        </FocusedAlert>
      )}
      {openTotal <= 0 ? (
        <>
          <p className="font-medium">{t("nothingOpen")}</p>
          <Close onClose={onClose} />
        </>
      ) : (
        <>
          <ul className="mb-4 flex flex-col gap-1.5 text-sm">
            {charges.map((c) => (
              <li key={c.id} className="flex items-baseline justify-between gap-4">
                <span className="min-w-0 break-words">{c.label}</span>
                <span className="shrink-0 tabular-nums">{f.money(c.left)}</span>
              </li>
            ))}
          </ul>
          <AmountField
            id="keep-amount"
            label={t("amount")}
            value={typed}
            onChange={setTyped}
            invalid={typed !== "" && amount <= 0}
          />
          {tooMuch ? (
            <p role="alert" className="mt-2 text-sm font-medium text-destructive">
              {t("atMost", { amount: f.money(most) })}
            </p>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              {held > amount ? t("once", { amount: f.money(held - amount) }) : t("onceAll")}
            </p>
          )}
          <Footer
            pending={pending}
            onClose={onClose}
            locked={pending}
            disabled={amount <= 0 || tooMuch}
            confirm={
              pending
                ? t("working")
                : amount <= 0 || tooMuch || held === amount
                  ? t("confirmAll", { keep: f.money(Math.max(amount, 0)) })
                  : t("confirm", { keep: f.money(amount), rest: f.money(held - amount) })
            }
          />
        </>
      )}
    </form>
  );
}

/** "Let ฿5,000 go?": one question, for everybody who may take money. */
export function LetHoldGo({ open, onClose, slug, orderId, hold, timeZone }: Common) {
  const t = useTranslations("CardHold.letGo");
  return (
    <OrderSheet open={open} onClose={onClose} title={t("title")}>
      <LetGo {...{ slug, orderId, hold, timeZone, onClose }} />
    </OrderSheet>
  );
}

function LetGo({ slug, orderId, hold, timeZone, onClose }: Omit<Common, "open">) {
  const { face, pending, send, look } = useStep(slug, orderId, hold, "let_go");
  return (
    <LetGoFace
      face={face}
      pending={pending}
      amount={hold.amount}
      currency={hold.currency}
      timeZone={timeZone}
      onLetGo={() => send({ what: "let_go", amount: hold.amount }, { what: "let_go", orderId, pageId: hold.id })}
      onLook={look}
      onClose={onClose}
    />
  );
}

export function LetGoFace({
  face,
  pending,
  amount,
  currency,
  timeZone,
  onLetGo,
  onLook,
  onClose,
}: {
  face: StepFace;
  pending: boolean;
  amount: number;
  currency: string;
  timeZone: string;
  onLetGo: () => void;
  onLook: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("CardHold.letGo");
  const f = useOrderFormat(currency, timeZone);
  if (face.face !== "ask") return <Settled face={face} held={amount} {...{ currency, timeZone, pending, onLook, onClose }} onAgain={onLetGo} />;
  return (
    <div data-testid="let-hold-go">
      {face.refused && <Problem refused={face.refused} {...{ currency, timeZone }} />}
      <p className="text-lg font-semibold">{t("question", { amount: f.money(amount) })}</p>
      <p className="mt-1 text-sm text-muted-foreground">{t("warning")}</p>
      <Footer
        pending={pending}
        onClose={onClose}
        locked={pending}
        destructive
        confirm={t(pending ? "working" : "confirm")}
        onConfirm={onLetGo}
      />
    </div>
  );
}

/** Done, over, or "we don't know yet". */
function Settled({
  face,
  held,
  currency,
  timeZone,
  pending,
  onAgain,
  onLook,
  onWithdraw,
  onClose,
}: {
  face: Exclude<StepFace, { face: "ask" }>;
  held: number;
  currency: string;
  timeZone: string;
  pending: boolean;
  onAgain: (amount: number) => void;
  onLook: () => void;
  onWithdraw?: (linkId: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("CardHold");
  const f = useOrderFormat(currency, timeZone);
  if (face.face === "done") {
    const { what, amount } = face.step;
    if (what === "keep" && !face.inBooks)
      return (
        <div data-testid="hold-step" data-face="not-in-books">
          <FocusedAlert answer={face} className="font-semibold">
            {t("keep.takenNotInBooks", { amount: f.money(amount) })}
          </FocusedAlert>
          <Close onClose={onClose} />
        </div>
      );
    return (
      <div data-testid="hold-step" data-face="done">
        <p role="status" className="rounded-lg bg-leaf-soft px-3 py-4 text-center text-lg font-semibold text-leaf">
          {what === "let_go"
            ? t("letGo.done", { amount: f.money(amount) })
            : held > amount
              ? t("keep.keptAndRest", { amount: f.money(amount), rest: f.money(held - amount) })
              : t("keep.kept", { amount: f.money(amount) })}
        </p>
        <Close onClose={onClose} />
      </div>
    );
  }
  if (face.face === "over")
    return (
      <div data-testid="hold-step" data-face="over">
        <FocusedAlert answer={face} className="font-medium">
          {t(`problem.${face.reason}`)}
        </FocusedAlert>
        <Close onClose={onClose} />
      </div>
    );
  const { step, stillHeld, refused } = face;
  const own = step.what === "keep" ? "keep" : "letGo";
  return (
    <div data-testid="hold-step" data-face="unknown" className="flex flex-col gap-2">
      <FocusedAlert answer={face} className="font-semibold">
        {t(`${own}.unknown`, { amount: f.money(step.amount) })}
      </FocusedAlert>
      {refused && <Problem refused={refused} {...{ currency, timeZone, pending, onWithdraw }} />}
      {stillHeld && <p>{t(`${own}.stillHeld`)}</p>}
      <p className="text-sm text-muted-foreground">{t(`${own}.againHint`)}</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="h-12" disabled={pending} focusableWhenDisabled onClick={() => onAgain(step.amount)}>
          {t(`${own}.again`, { amount: f.money(step.amount) })}
        </Button>
        <Button type="button" className="h-12" disabled={pending} focusableWhenDisabled onClick={onLook}>
          {t(pending ? "checkWorking" : "check")}
        </Button>
      </div>
    </div>
  );
}

function Close({ onClose }: { onClose: () => void }) {
  const t = useTranslations("CardHold");
  return (
    <Button type="button" className="mt-5 h-12 w-full" onClick={onClose}>
      {t("done")}
    </Button>
  );
}

const WITH_WORDS = ["order_changed", "overpayment", "deposit_exceeded", "not_in_books", "not_allowed", "dispute_open", "try_again", "page_open", "link_page_open", "given_up"] as const;

type Withdraws = {
  pending?: boolean;
  /** Only a Keep is ever refused for an open page. */
  onWithdraw?: (linkId: string) => void;
};

function Problem({
  refused,
  currency,
  timeZone,
  pending,
  onWithdraw,
}: { refused: Refusal; currency: string; timeZone: string } & Withdraws) {
  const t = useTranslations("CardHold");
  const f = useOrderFormat(currency, timeZone);
  const { reason, linkId, what, amount = 0, open = 0, held = 0, left = 0 } = refused;
  const numbers = { amount: f.money(amount), open: f.money(open), held: f.money(held), left: f.money(left) };
  return (
    <div className="mb-3">
      <FocusedAlert answer={refused} className="text-destructive">
        {reason === "step_open"
          ? t(`problem.step_open_${what ?? "keep"}`, numbers)
          : t(`problem.${WITH_WORDS.find((r) => r === reason) ?? "failed"}`, numbers)}
      </FocusedAlert>
      {reason === "link_page_open" && linkId && onWithdraw && (
        <Button type="button" variant="outline" className="mt-3 h-12 w-full" disabled={pending} focusableWhenDisabled onClick={() => onWithdraw(linkId)}>
          {t("withdrawLink")}
        </Button>
      )}
    </div>
  );
}
