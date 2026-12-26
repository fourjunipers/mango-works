"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  AgreementCard,
  PickupAgreement,
  type OrderAgreementProps,
} from "@/components/agreement/order-agreement";
import { AddCustomerSheet, type AddCustomerFrom } from "@/components/order/add-customer";
import {
  ChangeDialogs,
  type ChangeKind,
  type ChangeOpen,
} from "@/components/order/change-dialogs";
import type { CustomerCardProfile } from "@/components/order/customer-card";
import { BookedMailFailed } from "@/components/order/booked-mail";
import { CanceledMailNotice } from "@/components/order/canceled-mail";
import { useOrderFormat } from "@/components/order/format";
import {
  HistoryCard,
  type HistoryEntry,
} from "@/components/order/history-card";
import { AddChargeDialog, RemoveChargeDialog } from "@/components/order/staff-charge";
import type { CancelChoice } from "@/components/order/cancel-dialog";
import { RemovedNote, useLineRemoval } from "@/components/order/line-remove";
import { CorrectReadingDialog } from "@/components/order/correct-reading";
import { HandoverBlock, type Correcting } from "@/components/order/handover-block";
import { useHandoverChecks } from "@/components/order/handover-check-fields";
import { LateMailLine, MailTop, OrderMailProvider, OrderMessages } from "@/components/mail/order-mail";
import type { OrderMails } from "@/lib/order-mail";
import { OrderPageView } from "@/components/order/order-page-view";
import { RefundOwedWarning } from "@/components/order/refund-owed";
import { RefusalMessage } from "@/components/order/refusal";
import { DepositPapers, PapersOnTop, paperUnder, type OrderPapers } from "@/components/papers/order-papers";
import { DraftNote, RentalCounts } from "@/components/order/rental-count";
import type { SavedCount } from "@/lib/saved-counts-data";
import {
  AmountField,
  field,
  Footer,
  MethodField,
  type Money,
} from "@/components/order/dialog-bits";
import { LostAnswer, LostNotice, type MoneySent } from "@/components/order/lost-answer";
import { EarlyPickUp, PickUpForm } from "@/components/order/pickup-form";
import { DepositPencilDialog } from "@/components/order/deposit-pencil";
import { LinePriceSaved } from "@/components/order/line-price-saved";
import { SettleDepositDialog } from "@/components/order/settle-deposit";
import { TakeMoneySheet, TakeNotice } from "@/components/order/take-money";
import { UndoPaymentDialog } from "@/components/order/undo-payment";
import { OrderSheet } from "@/components/order/sheet";
import { nextAfterCancel, type AfterCancel } from "@/lib/after-cancel";
import type { Renewal } from "@/lib/renewals";
import { asksAboutReadings, type HandoverLine, type SentCheck } from "@/lib/handover-checks";
import {
  isLost,
  refusedWith,
  sending,
  settled,
  shownIn,
  stillInDoubt,
  type Unanswered,
} from "@/lib/lost-answer";
import type { ActionResult } from "@/lib/order-calls";
import type { CanceledMail } from "@/lib/canceled-mail";
import { mayAddCustomer } from "@/lib/order-customer";
import { oneAtATime } from "@/lib/one-at-a-time";
import { removeAtOnce } from "@/lib/remove-line";
import { reserveAtOnce } from "@/lib/reserve-at-once";
import { seenOf } from "@/lib/reserve-seen";
import { useReadAgain } from "@/lib/use-read-again";
import { useSuggestedAmount } from "@/components/order/use-suggested-amount";
import {
  holdRanOut,
  moneyAfterHold,
  revertChoices,
  type DepositSource,
} from "@/lib/order-page";
import {
  isOnlineChannel,
  type RefusalAnswer,
  type RefusalContext,
  isOnlineHold,
  reservedAgain,
} from "@/lib/order-refusals";
import type { ChargeView, OrderView, OtherOrderView, RemoveTarget } from "@/lib/order-view";
import type { OrderViewRead } from "@/lib/order-view-read";
import { parseMoney } from "@/lib/money";
import { offeredPayment, refundOwedAgain, refundStep } from "@/lib/refund-limit";
import {
  cardRefusal,
  choosePayment,
  chooseWay,
  mayRefundByCard,
  refundNeedsPayment,
  refundStart,
  type RefundablePayment,
} from "@/lib/refund-way";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import { isPilotHidden } from "@/lib/pilot-hide";
import type { Undoable } from "@/lib/undo-payment";
import type { ChargeBike } from "@/lib/staff-charges";
import { earlyStart, pickupStays } from "@/lib/pickup-refusal";
import { nothingLeft, pickupSoon, takeSumOf, toPayNow } from "@/lib/take-money";
import {
  addStaffCharge,
  archiveOrder,
  cancelOrder,
  confirmOrder,
  correctReading,
  otherOrders,
  pickUp,
  recordDeposit,
  refundCredit,
  restoreOrder,
  revertPickup,
  revertReturn,
  sendCanceledMail,
  unarchiveOrder,
  undoPayment,
  unreserveOrder,
  voidStaffCharge,
  writeOffCredit,
} from "./actions";
import { cancelRental, previewCancelRental, previewReserve, reserveOrHold } from "./change-actions";
import { depositPencil, setOrderDeposit } from "./deposit-actions";
import { previewLinePrice, saveLinePrice } from "./line-price-actions";
import { correctSetup, handoverSetup } from "./handover-actions";
import { useTakeMoney } from "./use-take-money";

type Failed = Extract<ActionResult, { ok: false }> & {
  action?: RefusalContext["action"];
  /** It came after its dialog was closed: it stays until this is sent again. */
  late?: string;
};

/** Does the dialog show this refusal itself, and stay open? */
type Kept = (refusal: RefusalAnswer) => { stays: boolean };

type Dialog =
  | { kind: "pick_up"; rentalId: string | null }
  | { kind: "refund" }
  | { kind: "write_off" }
  /** `keep`: the extra charge it was opened from, to keep what is open on it. */
  | { kind: "deposit_settle"; rentalId: string; keep?: ChargeView }
  | { kind: "undo_payment"; payment: Undoable }
  | { kind: "deposit_pencil" }
  | { kind: "add_charge" }
  | { kind: "remove_charge"; chargeId: string }
  | { kind: "revert" }
  | ({ kind: "correct" } & { record: Correcting })
  | { kind: "confirm"; step: "archive" | "unarchive" | "unreserve" | "restore" };

/** The action a dialog sends, for a late refusal: the same one sent again takes it away. */
const sends = (d: Dialog | ChangeOpen) =>
  [d.kind, "step" in d && d.step, "chargeId" in d && d.chargeId, "record" in d && d.record.inspectionId, "rentalId" in d && d.rentalId, "payment" in d && d.payment.id]
    .filter(Boolean)
    .join(":");

const changeKinds: Record<string, ChangeKind> = {
  return: "return",
  extend: "extend",
  swap: "swap",
  change_dates: "change_dates",
  edit_return_time: "edit_return_time",
  change_late_charge: "change_late_charge",
  return_early: "return_early",
  assign_unit: "assign_unit",
};

/**
 * The order page's behaviour (Phase 3 stage 9): OrderPageView laid out from
 * the read, each action sent to the database through the server actions,
 * the refusal shown in words under the header when one comes back, and the
 * page read again after anything the database took. Priced changes open
 * ChangeDialogs (components/order/change-dialogs.tsx).
 */
export function OrderPageClient({
  slug,
  read,
  order,
  chargeBikes,
  archiveDays,
  savedCounts,
  agreements,
  customerProfile,
  renewals,
  handovers,
  mayCorrect,
  history,
  nowIso,
  depositSources,
  payments,
  undoable,
  papers,
  canceledMail,
  bookedMailFailed,
  mails,
  onlinePayments,
  justReserved = false,
  paymentLink,
}: {
  slug: string;
  read: OrderViewRead;
  order: OrderView;
  /** The vehicles an extra charge can be about; none: no "Add a charge". */
  chargeBikes: ChargeBike[];
  /** An archived order: after how many days a settled one is archived by itself. */
  archiveDays: number | null;
  /** What is free now for a draft's lines, and for what an order saved short waits for. */
  savedCounts: SavedCount[];
  /** The signed agreements; null when the shop has no terms. */
  agreements: OrderAgreementProps["agreements"];
  /** The customer's profile and "Do not rent"; null when it can't be read. */
  customerProfile: CustomerCardProfile | null;
  /** Tax and insurance of the vehicles to hand over (pickup dialog warnings). */
  renewals: Renewal[];
  /** The Check-out / Check-in block's lines, of every rental. */
  handovers: HandoverLine[];
  /** An owner or a manager: "Correct reading" under each record. */
  mayCorrect: boolean;
  history: HistoryEntry[];
  nowIso: string;
  depositSources: DepositSource[];
  payments: RefundablePayment[];
  /** What an owner or a manager can undo now. */
  undoable: Undoable[];
  papers: OrderPapers;
  /** Where the mail about an online booking's cancel stands. */
  canceledMail: CanceledMail | null;
  /** "Booked" never reached the customer. */
  bookedMailFailed: boolean;
  /** What can be emailed and what was; null: sending is off. */
  mails: OrderMails | null;
  /** <OrderPayments>: drawn by the server, right under the header. */
  onlinePayments: ReactNode;
  /** New order has just reserved it: a walk-in pays now. */
  justReserved?: boolean;
  /** <OrderPaymentLink>: drawn by the server, under "Take payment". */
  paymentLink: ReactNode;
}) {
  const t = useTranslations("OrderActions");
  const readAgain = useReadAgain();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState<Failed[]>([]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [change, setChange] = useState<ChangeOpen | null>(null);
  // Papers 1.R: the payment a refused refund's credit belongs to, offered
  // in the refund dialog (refund_other_payment).
  const [refundOffer, setRefundOffer] = useState<string | null>(null);
  const [others, setOthers] = useState<Record<string, OtherOrderView[] | undefined>>({});
  const [adding, setAdding] = useState<AddCustomerFrom | null>(null);
  // What opens by itself once the canceled order was read again.
  const [next, setNext] = useState<AfterCancel[]>([]);
  const base = { slug, orderId: order.id };
  const depositHeld = depositSources.reduce((sum, d) => sum + d.left, 0);
  // Set below: the payment window is not one of the dialogs, and can lie over one.
  const [taking, setTaking] = useState(false);
  const following =
    dialog === null && change === null && !taking
      ? nextAfterCancel(next, {
          canceled: order.status === "canceled",
          credit: order.payments.credit,
          deposit: depositHeld,
        })
      : null;
  if (following) {
    setNext(following.rest);
    if (following.open)
      setDialog(
        following.open === "refund"
          ? { kind: "refund" }
          : { kind: "deposit_settle", rentalId: "" },
      );
  }
  const timeStep = read.settings.time_step_minutes;

  // The shop's clock, ticking so a hold that runs out while the page is
  // open is said at once (the server settles it on the next call).
  const [now, setNow] = useState(() => new Date(nowIso));
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  const ranOut = holdRanOut(order, now);
  const pickedUp = order.rentals.some((r) => r.stage === "out" || r.stage === "returned");
  const agreement = { slug, orderId: order.id, timeZone: order.timeZone, agreements, pickedUp };
  const addable = mayAddCustomer(order) && !pickedUp;

  // The dialog open now, for an answer that comes after its own was closed.
  const openNow = useRef(dialog);
  useEffect(() => {
    openNow.current = dialog;
  });
  // Money sent and not surely answered (lib/lost-answer.ts).
  const [waiting, setWaiting] = useState<Unanswered<MoneySent, Dialog>[]>([]);
  const waitingShown = shownIn(waiting, dialog);
  const changeNow = useRef(change);
  const shownNow = useRef(waitingShown);
  useEffect(() => {
    changeNow.current = change;
    shownNow.current = waitingShown;
  });
  // A sheet that got a refusal or no answer is closed: the order is read again.
  const sheetOpen = dialog !== null || change !== null || taking;
  useEffect(() => {
    if (!sheetOpen) readAgain.ifOld();
  }, [sheetOpen, readAgain]);
  // Once a charge is removed its button goes, and its line takes the focus:
  // here, after the sheet has given it back to that button.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (dialog !== null || focusNext.current === null) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  }, [dialog]);
  /** An action is sent: the refusals go, but for the late ones of other actions. */
  const clearFor = (action: string | null) =>
    setFailed((all) => all.filter((f) => f.late && f.late !== action));

  /** Pick up; without a customer the database refuses it, so that comes first. */
  const openPickUp = (rentalId: string | null) =>
    mayAddCustomer(order) ? setAdding("pickup") : setDialog({ kind: "pick_up", rentalId });

  // Two quick taps on a Confirm send it once.
  const [gate] = useState(oneAtATime);
  const send = (
    call: () => Promise<ActionResult>,
    after?: () => void,
    action?: RefusalContext["action"],
    /** Does the dialog show this refusal itself, and stay open? */
    kept?: Kept,
    /** The dialog that sends it; its answer closes no other. */
    sentFrom: Dialog | null = dialog,
  ): boolean => {
    // False: another call is on its way, and nothing was sent.
    if (!gate.take()) return false;
    const sent = sentFrom && sends(sentFrom);
    const closeIt = () => setDialog((now) => (now === sentFrom ? null : now));
    clearFor(sent);
    start(async () => {
      const answer = await answered(call, NO_ANSWER);
      gate.release();
      if (answer.ok) {
        closeIt();
        after?.();
      } else {
        if (!kept?.(answer.refusal).stays) {
          const refused: Failed = {
            ...answer,
            action,
            late: sent && openNow.current !== sentFrom ? sent : undefined,
          };
          setFailed((all) => [...all, refused]);
          // The refusal is read first: no window opens over it.
          setNext([]);
          closeIt();
        }
      }
      // No answer: the page keeps what was sent, so it isn't read again
      // until the next answer comes or the sheet is closed.
      if (answer.ok || answer.refusal.reason !== "no_answer") return readAgain.now();
      readAgain.later();
      if (openNow.current === null && changeNow.current === null) readAgain.ifOld();
    });
    return true;
  };

  // The payment window: rental and deposit in one press.
  const take = useTakeMoney({
    slug,
    order,
    now,
    turn: (call) => {
      if (!gate.take()) return false;
      clearFor(null);
      start(async () => {
        await call();
        gate.release();
      });
      return true;
    },
    onStored: readAgain.now,
    onUnsure: () => {
      readAgain.later();
      if (!shownTaking.current) readAgain.ifOld();
    },
    onRefused: (answer, closed) => {
      if (closed) {
        setFailed((all) => [...all, { ...answer, action: "take_money", late: "take_money" }]);
        setNext([]);
      }
      readAgain.now();
    },
  });
  if (taking !== take.state.open) setTaking(take.state.open);
  const shownTaking = useRef(taking);
  useEffect(() => {
    shownTaking.current = taking;
  });
  // A canceled or an archived order takes no money, and a booking of the
  // shop's own page is paid there.
  const mayTake =
    order.status !== "canceled" && order.status !== "archived" && !isOnlineHold(order);
  const openTake = mayTake ? () => take.open() : undefined;
  // A walk-in whose pickup is now pays at once: the window opens by itself.
  const payAtCounter = () => {
    if (mayTake && pickupSoon(order, now) && !nothingLeft(takeSumOf(order, now))) take.open();
  };
  const [arriving, setArriving] = useState(justReserved);
  if (arriving) {
    setArriving(false);
    payAtCounter();
  }
  useEffect(() => {
    // The address goes back to the order's own, once the window is there: a
    // reload opens none.
    if (justReserved) window.history.replaceState(null, "", window.location.pathname);
  }, [justReserved]);

  /** Reserve of a draft: at once, or its window when the price changed. */
  const reserve = () => {
    const shown = { total: order.totals.total, seen: seenOf(read) };
    let ask = false;
    send(
      async () => {
        const answer = await reserveAtOnce(
          shown,
          () => previewReserve(slug, order.id),
          (pricedAs, figures) => reserveOrHold(slug, order.id, "reserve", pricedAs, figures),
        );
        ask = answer.ok && answer.ask === true;
        return answer;
      },
      () => {
        if (ask) setChange({ kind: "reserve", rentalId: null, initial: { shown } });
        else payAtCounter();
      },
      undefined,
      undefined,
      null,
    );
  };

  // The X at the end of a line: at once, or its window when there is something to say.
  const line = useLineRemoval(order);
  const removeLine = (target: RemoveTarget) => {
    let ask = false;
    const went = send(
      async () => {
        const answer = await answered(
          () =>
            removeAtOnce(
              () => previewCancelRental(slug, order.id, target.rentalId),
              (shown) => cancelRental(slug, order.id, target.rentalId, shown, true),
            ),
          NO_ANSWER,
        );
        ask = answer.ok && answer.ask === true;
        if (answer.ok && !ask) line.gone();
        else line.stays();
        return answer;
      },
      () => {
        if (ask) setChange({ kind: "cancel_rental", rentalId: target.rentalId, initial: { line: target } });
      },
      "cancel_rental",
      undefined,
      null,
    );
    if (went) line.sent(target);
  };

  /** Cancel order, then what was chosen for the money: calls of their own. */
  const cancel = ({ money, giveBack, note }: CancelChoice) => {
    const shown = order.payments.paid;
    const deposit: AfterCancel[] = giveBack ? ["deposit"] : [];
    setNext([]);
    return send(
      () => cancelOrder(base, note),
      () => {
        if (money === "keep")
          send(() => writeOffCredit(base, shown, null), () => setNext(deposit), undefined, undefined, null);
        else setNext(money === "refund" ? ["refund", ...deposit] : deposit);
      },
    );
  };

  /**
   * A refund, a deposit given back or kept, or a payment undone. Until a sure answer comes the
   * page keeps it: its dialog then shows it in place of the form, and the
   * next press sends the very same.
   */
  const sendMoney = (sent: MoneySent) => {
    const from = dialog;
    if (!from) return;
    const key = sent.money.idempotencyKey;
    const lostBefore = isLost(waiting, key);
    // Closed and opened again meanwhile, a dialog that shows this very one goes too.
    const closeAgain = () => {
      const here = openNow.current;
      if (shownNow.current?.sent.money.idempotencyKey === key)
        setDialog((now) => (now === here ? null : now));
    };
    const went = send(
      () => sentAs(base, sent),
      () => {
        closeAgain();
        setRefundOffer(null);
        setWaiting((all) => settled(all, key));
      },
      "money",
      (refusal) => {
        const { reason } = refusal;
        // The form stays open and asks: "Refund that one?" Closed meanwhile,
        // or sent again after a lost answer (no form with the amount typed
        // is there any more), the page says the refusal instead.
        const offer =
          sent.kind === "refund" && !lostBefore && openNow.current === from
            ? offeredPayment(refusal, payments)
            : null;
        setRefundOffer(offer);
        const stays = offer !== null || stillInDoubt(reason, lostBefore);
        setWaiting((all) => refusedWith(all, key, reason));
        if (!stays) closeAgain();
        return { stays };
      },
      from,
    );
    if (went) setWaiting((all) => sending(all, sent, from));
  };
  const lostAnswer = waitingShown && (waitingShown.lost || waitingShown.reopened) && (
    <LostAnswer
      waiting={waitingShown}
      payments={payments}
      currency={order.currency}
      timeZone={order.timeZone}
      pending={pending}
      onClose={() => setDialog(null)}
      onAgain={() => sendMoney(waitingShown.sent)}
      onNew={() => setWaiting((all) => settled(all, waitingShown.sent.money.idempotencyKey))}
    />
  );

  return (
    <OrderMailProvider {...base} timeZone={order.timeZone} mails={mails}>
      <OrderPageView
        order={order}
        now={now}
        timeStepMinutes={timeStep}
        pending={pending}
        otherOrders={others}
        orderHref={(id) => `/${slug}/orders/${id}`}
        customerProfile={customerProfile}
        paperUnder={paperUnder(slug, papers)}
        paymentLink={paymentLink}
        depositPapers={<DepositPapers slug={slug} papers={papers} />}
        mailNotice={
          bookedMailFailed ? (
            <BookedMailFailed />
          ) : canceledMail && (
            <CanceledMailNotice
              mail={canceledMail}
              currency={order.currency}
              timeZone={order.timeZone}
              pending={pending}
              onSend={(again) => send(() => sendCanceledMail(base, again))}
            />
          )
        }
        depositHeld={depositHeld}
        undoable={undoable}
        agreement={
          agreements && <AgreementCard {...agreement} onAddCustomer={addable ? () => setAdding("card") : undefined} />
        }
        removal={{ onRemove: removeLine, leaving: line.leaving, pending }}
        linePrice={(p) => (
          <LinePriceSaved
            key={`${p.lineId}/${p.each}`}
            pencil={p}
            currency={order.currency}
            preview={(each, scope) =>
              previewLinePrice(slug, order.id, { rentalId: p.rentalId, lineId: p.lineId, scope, each })
            }
            save={(each, scope, shown) =>
              saveLinePrice(slug, order.id, { rentalId: p.rentalId, lineId: p.lineId, scope, each }, shown)
            }
            onDone={() => void readAgain.now()}
          />
        )}
        linesNote={<RemovedNote name={line.removed} />}
        banner={
          <>
            {onlinePayments}
            <MailTop />
            <LateMailLine />
            <PapersOnTop slug={slug} currency={order.currency} papers={papers} />
            {failed.map((f, i) => (
              <div key={f.late ?? i} className="mb-4">
                <RefusalMessage
                  refusal={f.refusal}
                  overlap={f.overlap}
                  currency={order.currency}
                  timeZone={order.timeZone}
                  action={f.action}
                  closed
                  online={isOnlineChannel(order.channel)}
                />
              </div>
            ))}
            {waiting
              .filter((w) => w.lost && w.sent !== waitingShown?.sent)
              .map(({ sent }) => (
                <LostNotice
                  key={sent.money.idempotencyKey}
                  sent={sent}
                  currency={order.currency}
                  timeZone={order.timeZone}
                  onOpen={() => setDialog(dialogOf(sent))}
                />
              ))}
            {take.state.phase === "lost" && !taking && take.state.press && (
              <TakeNotice
                press={take.state.press}
                currency={order.currency}
                timeZone={order.timeZone}
                onOpen={() => take.open()}
              />
            )}
            {ranOut && (
              <p
                role="status"
                data-testid="hold-ran-out"
                className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
              >
                {t("hold.ranOut")}
              </p>
            )}
            {moneyAfterHold(order) && (
              <p
                role="status"
                data-testid="money-after-hold"
                className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
              >
                {t("hold.moneyAfter")}
              </p>
            )}
            {read.order.status === "draft" && <DraftNote />}
            {pending && (
              <p role="status" className="sr-only">
                {t("working")}
              </p>
            )}
          </>
        }
        rentalBelow={(rental) => (
          <>
            <RentalCounts counts={savedCounts} rentalId={rental.id} timeZone={order.timeZone} />
            <HandoverBlock
              lines={handovers.filter((l) => l.rentalId === rental.id)}
              currency={order.currency}
              timeZone={order.timeZone}
              onCorrect={
                // A canceled or an archived order is left as it is, as the database has it.
                mayCorrect && read.order.status === "booked"
                  ? (record) => setDialog({ kind: "correct", record })
                  : undefined
              }
            />
          </>
        )}
        asideEnd={
          <>
            <OrderMessages />
            <HistoryCard
              cancelNote={order.cancel?.note}
              events={history}
              currency={order.currency}
              timeZone={order.timeZone}
            />
          </>
        }
        handlers={{
          onMainAction: (main) => {
            switch (main.action) {
              case "confirm":
                return void send(() => confirmOrder(base), payAtCounter);
              case "reserve":
                return reserve();
              case "pick_up":
                return openPickUp(main.rentalId);
              case "return": {
                const out = order.rentals.find(
                  (r) => r.stage === "out" && (!main.rentalId || r.id === main.rentalId),
                );
                return setChange({ kind: "return", rentalId: out?.id ?? null });
              }
              case "archive":
                return setDialog({ kind: "confirm", step: "archive" });
              case "restore":
                return setDialog({ kind: "confirm", step: "restore" });
            }
          },
          onMoreAction: (action) => {
            switch (action) {
              case "take_payment":
                return openTake?.();
              case "refund":
                return setDialog({ kind: "refund" });
              case "add_products":
                return setChange({ kind: "add_products", rentalId: null });
              case "coupon":
                if (isPilotHidden("coupons")) return;
                return setChange({ kind: "coupon", rentalId: null });
              case "unreserve":
              case "archive":
              case "unarchive":
                return setDialog({ kind: "confirm", step: action });
              case "revert":
                return setDialog({ kind: "revert" });
            }
          },
          onRentalAction: (rentalId, action) => {
            if (action === "pick_up")
              return openPickUp(rentalId);
            const kind = changeKinds[action];
            if (kind) setChange({ kind, rentalId });
          },
          onCancel: cancel,
          onTakePayment: openTake,
          // An archived order takes no refund and no deposit: unarchive it first.
          onRefund:
            read.may.refund && order.status !== "archived"
              ? () => setDialog({ kind: "refund" })
              : undefined,
          onKeep: read.may.write_off_credit
            ? () => setDialog({ kind: "write_off" })
            : undefined,
          onSettleDeposit:
            depositSources.length > 0 && order.status !== "archived"
              ? (rentalId) => setDialog({ kind: "deposit_settle", rentalId })
              : undefined,
          onUndoPayment: (payment) => setDialog({ kind: "undo_payment", payment }),
          // The pencil: for those who may change a price, on an order that is
          // neither canceled nor archived (the database refuses the rest).
          onEditDeposit:
            read.may.change_price &&
            order.status !== "archived" &&
            order.status !== "canceled"
              ? () => setDialog({ kind: "deposit_pencil" })
              : undefined,
          onAddCharge:
            chargeBikes.length > 0 ? () => setDialog({ kind: "add_charge" }) : undefined,
          onRemoveCharge:
            read.order.status === "booked"
              ? (chargeId) => setDialog({ kind: "remove_charge", chargeId })
              : undefined,
          onKeepFromDeposit:
            depositSources.length > 0 && order.status !== "archived"
              ? (keep) => setDialog({ kind: "deposit_settle", rentalId: "", keep })
              : undefined,
          onAddCustomer: mayAddCustomer(order) ? () => setAdding("card") : undefined,
          onOtherOrdersOpen: (rentalId) => {
            if (others[rentalId]) return;
            void answered(() => otherOrders(base, rentalId), []).then((rows) =>
              setOthers((o) => ({ ...o, [rentalId]: rows })),
            );
          },
        }}
      />

      <AddCustomerSheet
        open={adding}
        slug={slug}
        order={order}
        onClose={() => setAdding(null)}
      />
      <PickUpDialog
        open={dialog?.kind === "pick_up" ? dialog : null}
        order={order}
        renewals={renewals}
        now={now}
        pending={pending}
        agreement={
          <PickupAgreement
            {...agreement}
            onAddCustomer={
              addable
                ? () => {
                    setDialog(null);
                    setAdding("pickup");
                  }
                : undefined
            }
          />
        }
        loadChecks={(rentalId) => handoverSetup(base, "reserved", rentalId ? [rentalId] : null)}
        onTakePayment={mayTake ? () => take.open(true) : undefined}
        onClose={() => setDialog((now) => (now?.kind === "pick_up" ? null : now))}
        onChangeDates={(rentalId) => {
          setDialog(null);
          setChange({ kind: "change_dates", rentalId });
        }}
        onConfirm={(rentalIds, checks, early, kept) =>
          send(() => pickUp(base, rentalIds, checks, early), undefined, undefined, kept)
        }
      />
      <CorrectReadingDialog
        open={dialog?.kind === "correct" ? dialog.record : null}
        at={
          dialog?.kind === "correct"
            ? (handovers
                .flatMap((l) => [l.out, l.in])
                .find((r) => r?.id === dialog.record.inspectionId)?.at ?? null)
            : null
        }
        currency={order.currency}
        timeZone={order.timeZone}
        pending={pending}
        load={(inspectionId) => correctSetup(base, inspectionId)}
        onClose={() => setDialog(null)}
        onConfirm={(inspectionId, check, kept) =>
          send(() => correctReading(base, inspectionId, check), undefined, undefined, kept)
        }
      />
      <TakeMoneySheet
        state={take.state}
        order={order}
        pending={pending}
        onSend={take.send}
        onClose={take.close}
      />
      <RefundDialog
        open={dialog?.kind === "refund"}
        order={order}
        payments={payments}
        lost={lostAnswer || undefined}
        offered={refundOffer}
        pending={pending}
        onClose={() => {
          setRefundOffer(null);
          // The browser says "closed" a moment later: the deposit's window may be open by then.
          setDialog((now) => (now?.kind === "refund" ? null : now));
        }}
        onConfirm={(money) => sendMoney({ kind: "refund", money })}
      />
      <AddChargeDialog
        open={dialog?.kind === "add_charge"}
        bikes={chargeBikes}
        lost={failed.some((f) => f.action === "add_charge" && f.refusal.reason === "no_answer")}
        currency={order.currency}
        timeZone={order.timeZone}
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(typed, kept) =>
          send(() => addStaffCharge(base, typed), undefined, "add_charge", kept)
        }
      />
      <RemoveChargeDialog
        charge={
          dialog?.kind === "remove_charge"
            ? (order.charges.find((c) => c.id === dialog.chargeId) ?? null)
            : null
        }
        currency={order.currency}
        timeZone={order.timeZone}
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(chargeId, why, kept) =>
          send(
            () => voidStaffCharge(base, chargeId, why),
            () => {
              focusNext.current = `charge-${chargeId}`;
            },
            "void_charge",
            kept,
          )
        }
      />
      <DepositPencilDialog
        open={dialog?.kind === "deposit_pencil"}
        currency={order.currency}
        timeZone={order.timeZone}
        load={() => depositPencil(slug, order.id)}
        save={(chosen) => setOrderDeposit(slug, order.id, chosen)}
        onClose={() => setDialog(null)}
        onSaved={() => void readAgain.now()}
      />
      <SettleDepositDialog
        open={dialog?.kind === "deposit_settle"}
        // The charge as the page has it now, not as it was at the tap.
        keep={
          dialog?.kind === "deposit_settle" && dialog.keep
            ? (order.charges.find((c) => c.id === dialog.keep?.id) ?? dialog.keep)
            : null
        }
        currency={order.currency}
        timeZone={order.timeZone}
        sources={depositSources}
        lost={lostAnswer || undefined}
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(money) => sendMoney({ kind: "deposit_settle", money })}
      />
      {dialog?.kind === "undo_payment" &&
        (lostAnswer ? (
          <OrderSheet
            open
            onClose={() => setDialog(null)}
            title={t(waitingShown?.sent.kind === "undo_payment" && waitingShown.sent.money.deposit ? "undo.whatDeposit" : "undo.what")}
          >
            {lostAnswer}
          </OrderSheet>
        ) : (
          <UndoPaymentDialog
            payment={dialog.payment}
            currency={order.currency}
            timeZone={order.timeZone}
            pending={pending}
            onClose={() => setDialog(null)}
            onConfirm={(money) => sendMoney({ kind: "undo_payment", money })}
          />
        ))}
      <RevertDialog
        open={dialog?.kind === "revert"}
        order={order}
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(choice) =>
          send(() =>
            choice.step === "pickup"
              ? revertPickup(base, [choice.rentalId])
              : revertReturn(base, choice.rentalId),
          )
        }
      />
      <StepDialog
        open={
          dialog?.kind === "confirm"
            ? dialog.step
            : dialog?.kind === "write_off"
              ? "write_off"
              : null
        }
        order={order}
        archiveDays={archiveDays}
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(step, note) =>
          send(
            () =>
            step === "archive"
              ? archiveOrder(base)
              : step === "unarchive"
                ? unarchiveOrder(base)
                : step === "unreserve"
                  ? unreserveOrder(base)
                  : step === "restore"
                    ? restoreOrder(base)
                    : writeOffCredit(base, order.payments.credit, note),
            undefined,
            step === "restore" ? "restore" : undefined,
          )
        }
      />
      <ChangeDialogs
        open={change}
        onClose={() => setChange(null)}
        onSent={(sentFrom) => clearFor(sends(sentFrom))}
        onDone={(sentFrom) => {
          setChange((now) => (now === sentFrom ? null : now));
          if (sentFrom.kind === "reserve") payAtCounter();
          readAgain.now();
        }}
        onRefused={readAgain.later}
        onRefusedClosed={(refused, sentFrom) => {
          setFailed((all) => [...all, { ok: false, ...refused, late: sends(sentFrom) }]);
          readAgain.ifOld();
        }}
        slug={slug}
        order={order}
        read={read}
        timeStepMinutes={timeStep}
        now={now}
        pending={pending}
      />
    </OrderMailProvider>
  );
}

/** The action that takes this money. */
function sentAs(base: { slug: string; orderId: string }, sent: MoneySent) {
  switch (sent.kind) {
    case "refund":
      return refundCredit(base, sent.money);
    case "deposit_settle":
      return recordDeposit(base, sent.money);
    case "undo_payment":
      return undoPayment(base, sent.money.paymentId, sent.money.idempotencyKey);
  }
}

/** The dialog of this money, opened again. */
function dialogOf(sent: MoneySent): Dialog {
  switch (sent.kind) {
    case "refund":
      return { kind: "refund" };
    case "deposit_settle":
      return { kind: "deposit_settle", rentalId: "" };
    case "undo_payment": {
      const { paymentId, deposit, amount, method, receivedAt, hasPaper } = sent.money;
      return {
        kind: "undo_payment",
        payment: { id: paymentId, kind: deposit ? "deposit_in" : "payment", amount, method, receivedAt, hasPaper },
      };
    }
  }
}

// ------------------------------------------------------------ dialogs

type PickUpDialogProps = {
  open: { rentalId: string | null } | null;
  order: OrderView;
  renewals: Renewal[];
  now: Date;
  pending: boolean;
  agreement: ReactNode;
  loadChecks: (rentalId: string | null) => ReturnType<typeof handoverSetup>;
  onClose: () => void;
  onConfirm: (
    rentalIds: string[] | null,
    checks: SentCheck[] | null,
    /** Yes to handing over more than an hour before the start. */
    early: boolean,
    kept: Kept,
  ) => void;
  /** Opens Change dates in place of this dialog. */
  onChangeDates: (rentalId: string) => void;
  /** Opens the payment window over the form. */
  onTakePayment?: () => void;
};

function PickUpDialog(props: PickUpDialogProps) {
  const t = useTranslations("OrderActions.pickUp");
  const { open, onClose } = props;
  return (
    <OrderSheet open={open !== null} onClose={onClose} title={t("title")}>
      {open && <PickUpBody {...props} rentalId={open.rentalId} />}
    </OrderSheet>
  );
}

/** Drawn only while the sheet is open: the readings start fresh each time. */
function PickUpBody({
  rentalId,
  order,
  loadChecks,
  onConfirm,
  onChangeDates,
  ...form
}: PickUpDialogProps & { rentalId: string | null }) {
  const checks = useHandoverChecks(() => loadChecks(rentalId));
  const [again, setAgain] = useState<RefusalAnswer | null>(null);
  // Too early: the question, with what the press would have sent.
  const [early, setEarly] = useState<{
    startsAt: string;
    rentalId: string | null;
    rentalIds: string[] | null;
    sent: SentCheck[] | null;
  } | null>(null);
  // Asked once: a later press of this dialog (a reading looked at) says it too.
  const [yes, setYes] = useState(false);
  // Closed while it was sending: the refusal shows on the page instead.
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const confirm = (
    rentalIds: string[] | null,
    sent: SentCheck[] | null,
    saidYes: boolean,
  ) => {
    setAgain(null);
    onConfirm(rentalIds, sent, saidYes, (refusal) => {
      const asked = open.current ? earlyStart(refusal) : null;
      if (asked) {
        setEarly({ ...asked, rentalIds, sent });
        return { stays: true };
      }
      const stays = pickupStays(refusal.reason, open.current);
      if (stays) {
        setEarly(null);
        checks.refused(refusal);
        if (!asksAboutReadings(refusal.reason)) setAgain(refusal);
      }
      return { stays };
    });
  };
  const datesOf = early?.rentalId ?? rentalId;
  return (
    <>
      {early && (
        <EarlyPickUp
          startsAt={early.startsAt}
          order={order}
          now={form.now}
          pending={form.pending}
          onChangeDates={datesOf ? () => onChangeDates(datesOf) : undefined}
          onConfirm={() => {
            setYes(true);
            confirm(early.rentalIds, early.sent, true);
          }}
        />
      )}
      {/* Kept beside the question, with everything typed. */}
      <div hidden={early !== null}>
        <PickUpForm
          {...form}
          rentalId={rentalId}
          order={order}
          checks={checks}
          toPay={toPayNow(takeSumOf(order, form.now, true))}
          onConfirm={(rentalIds, sent) => confirm(rentalIds, sent, yes)}
        />
      </div>
      {again && (
        <RefusalMessage
          className="mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
          refusal={again}
          currency={order.currency}
          timeZone={order.timeZone}
        />
      )}
    </>
  );
}

type RefundProps = {
  order: OrderView;
  payments: RefundablePayment[];
  /** The payment a refused refund's credit belongs to (papers 1.R). */
  offered: string | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (money: Money & { paymentId?: string | null; owedAgain?: number }) => void;
};

/** The refund's window. Its code is all here, down to the end of RefundForm. */
function RefundDialog({
  open,
  lost,
  ...rest
}: RefundProps & {
  open: boolean;
  /** One sent and not surely answered: shown in place of the form. */
  lost?: ReactNode;
}) {
  const t = useTranslations("OrderActions.money");
  return (
    <OrderSheet open={open} onClose={rest.onClose} title={t("refundTitle")}>
      {open && (lost ?? <RefundForm {...rest} />)}
    </OrderSheet>
  );
}

function RefundForm({ order, payments, offered, pending, onClose, onConfirm }: RefundProps) {
  const t = useTranslations("OrderActions.money");
  const tWay = useTranslations("OrderPage.payments.method");
  const tPaid = useTranslations("OrderActions.paidBy");
  const f = useOrderFormat(order.currency, order.timeZone);
  const [amount, setAmount] = useSuggestedAmount(order.payments.credit, order.currency);
  // The payment and the way of giving it back follow each other (refund-way.ts).
  const [{ paymentId, method }, setChoice] = useState(() =>
    refundStart(payments, order.payments.credit),
  );
  const setPaymentId = (id: string) => setChoice(choosePayment(id, method, payments));
  const setMethod = (way: Money["method"]) =>
    setChoice(chooseWay(way, paymentId, payments));
  const [note, setNote] = useState("");
  const needsPayment = refundNeedsPayment(method, paymentId, payments);
  const notByCard = cardRefusal({ paymentId, method }, offered, payments);
  const [key] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, order.currency);
  const invalid = amount !== "" && (minor === null || minor <= 0);
  // Issue 130: a refund above the credit makes the rest owed again. Said as
  // the amount is typed; the first press then asks again, and only a second
  // press of that figure sends it. Another amount (or a credit the page
  // read again) is another figure, so it asks again.
  const owed = minor ? refundOwedAgain(minor, order.payments.credit) : 0;
  const [askedOwed, setAskedOwed] = useState<number | null>(null);
  const step = refundStep(owed, askedOwed);
  const confirming = step === "confirm";
  // The credit belongs to another payment than the one chosen: asked until
  // staff choose it.
  const other =
    offered !== paymentId
      ? (payments.find((p) => p.id === offered) ?? null)
      : null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!minor || minor <= 0 || needsPayment) return;
        if (step === "warn") {
          setAskedOwed(owed);
          return;
        }
        onConfirm({
          amount: minor,
          method,
          note: note.trim() || null,
          idempotencyKey: key,
          paymentId: paymentId || null,
          // The server refuses (credit_changed) a refund that would take
          // more off paid charges than this: 0 when nothing was warned of.
          owedAgain: owed,
        });
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">
        {t("creditNow", { amount: f.money(order.payments.credit) })}
      </p>
      <AmountField
        id="money-amount"
        label={t("amount")}
        value={amount}
        onChange={setAmount}
        invalid={invalid}
      />
      <RefundOwedWarning
        owed={owed}
        confirming={confirming}
        currency={order.currency}
        timeZone={order.timeZone}
      />
      <MethodField
        terminal={mayRefundByCard(payments)}
        value={method}
        onChange={setMethod}
      />
      {method === "terminal" && !notByCard && (
        <p
          data-testid="refund-terminal-first"
          className="mt-2 rounded-lg border border-highlight-border bg-highlight px-3 py-2.5 text-sm font-medium text-highlight-foreground"
        >
          {t("terminalFirst")}
        </p>
      )}
      {payments.length > 0 && (
        <div className="mt-3">
          <label htmlFor="refund-payment" className="mb-1 block text-sm font-medium">
            {t("refundOf")}
          </label>
          <select
            id="refund-payment"
            className={field}
            value={paymentId}
            onChange={(e) => setPaymentId(e.target.value)}
          >
            <option value="">
              {t(method === "terminal" ? "refundChooseCard" : "refundAny")}
            </option>
            {payments.map((p) => (
              <option key={p.id} value={p.id}>
                {t("refundLeft", { left: f.money(p.left), amount: f.money(p.amount) })}
                {p.method && ` · ${tWay(p.method)}`} · {f.short(p.receivedAt)}
              </option>
            ))}
          </select>
        </div>
      )}
      {notByCard && (
        <p
          role="alert"
          data-testid="refund-not-by-card"
          className="mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          {t(notByCard.credit ? "cardNotForCredit" : "cardNotForPayment", {
            paid: tPaid(notByCard.paid),
          })}
        </p>
      )}
      {other && !notByCard && (
        <div
          role="alert"
          data-testid="refund-other-payment"
          className="mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          <p>
            {t("refundOtherPayment", {
              payment: `${f.money(other.amount)} · ${f.short(other.receivedAt)}`,
            })}
          </p>
          <button
            type="button"
            className="mt-2 font-medium underline"
            onClick={() => setPaymentId(other.id)}
          >
            {t("refundOtherYes")}
          </button>
        </div>
      )}
      <div className="mt-3">
        <label htmlFor="money-note" className="mb-1 block text-sm font-medium">
          {t("note")}
        </label>
        <input
          id="money-note"
          className={field}
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <Footer
        pending={pending}
        onClose={onClose}
        confirm={
          confirming
            ? t("refundOwedConfirm", { amount: f.money(owed) })
            : t("refundConfirm")
        }
        destructive={confirming}
        disabled={!minor || minor <= 0 || needsPayment}
      />
    </form>
  );
}

function RevertDialog({
  open,
  ...rest
}: {
  open: boolean;
  order: OrderView;
  pending: boolean;
  onClose: () => void;
  onConfirm: (choice: { rentalId: string; step: "pickup" | "return" }) => void;
}) {
  const t = useTranslations("OrderActions.revert");
  return (
    <OrderSheet open={open} onClose={rest.onClose} title={t("title")}>
      {open && <RevertForm {...rest} />}
    </OrderSheet>
  );
}

function RevertForm({
  order,
  pending,
  onClose,
  onConfirm,
}: {
  order: OrderView;
  pending: boolean;
  onClose: () => void;
  onConfirm: (choice: { rentalId: string; step: "pickup" | "return" }) => void;
}) {
  const t = useTranslations("OrderActions.revert");
  const choices = revertChoices(order.rentals);
  const [picked, setPicked] = useState(0);
  const choice = choices[picked];
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (choice) onConfirm(choice);
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">{t("intro")}</p>
      {order.charges.some((c) => c.kind === "staff_charge" && c.status.kind !== "void") && (
        <p className="mb-3 text-sm" data-testid="revert-charges-stay">
          {t("chargesStay")}
        </p>
      )}
      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">{t("title")}</legend>
        {choices.map((c, i) => (
          <label key={c.rentalId} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name="revert"
              checked={picked === i}
              onChange={() => setPicked(i)}
            />
            {t(c.step, { name: c.productName })}
            {c.plate && <span className="font-mono text-xs">{c.plate}</span>}
          </label>
        ))}
      </fieldset>
      <Footer pending={pending} onClose={onClose} confirm={t("confirm")} disabled={!choice} />
    </form>
  );
}

type Step = "archive" | "unarchive" | "unreserve" | "restore" | "write_off";

function StepDialog({
  open,
  ...rest
}: {
  open: Step | null;
  order: OrderView;
  archiveDays: number | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (step: Step, note: string | null) => void;
}) {
  const t = useTranslations("OrderActions.step");
  return (
    <OrderSheet
      open={open !== null}
      onClose={rest.onClose}
      title={
        open
          ? t(`${open === "restore" && reservedAgain(rest.order) ? "restore_online" : open}.title`)
          : ""
      }
    >
      {open && <StepForm step={open} {...rest} />}
    </OrderSheet>
  );
}

function StepForm({
  step,
  order,
  archiveDays,
  pending,
  onClose,
  onConfirm,
}: {
  step: Step;
  order: OrderView;
  archiveDays: number | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (step: Step, note: string | null) => void;
}) {
  const t = useTranslations("OrderActions.step");
  const f = useOrderFormat(order.currency, order.timeZone);
  const [note, setNote] = useState("");
  const words = step === "restore" && reservedAgain(order) ? "restore_online" : step;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(step, note.trim() || null);
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(`${words}.intro`, { amount: f.money(order.payments.credit) })}
      </p>
      {step === "restore" && (order.cancel?.kept ?? 0) > 0 && (
        <p className="mt-2 text-sm" data-testid="restore-kept">
          {t("restore.kept", { amount: f.money(order.cancel!.kept) })}
        </p>
      )}
      {step === "unarchive" && archiveDays !== null && (
        <p className="mt-2 text-sm text-muted-foreground" data-testid="unarchive-days">
          {t("unarchive.again", { days: archiveDays })}
        </p>
      )}
      {step === "write_off" && (
        <div className="mt-3">
          <label htmlFor="write-off-note" className="mb-1 block text-sm font-medium">
            {t("write_off.note")}
          </label>
          <input
            id="write-off-note"
            className={field}
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      )}
      <Footer pending={pending} onClose={onClose} confirm={t(`${words}.confirm`, { amount: f.money(order.payments.credit) })}
      />
    </form>
  );
}
