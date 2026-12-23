"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ChangeDialogs,
  type ChangeKind,
  type ChangeOpen,
} from "@/components/order/change-dialogs";
import type { CustomerCardProfile } from "@/components/order/customer-card";
import { useOrderFormat } from "@/components/order/format";
import {
  HistoryCard,
  type HistoryEntry,
} from "@/components/order/history-card";
import { AddChargeDialog, RemoveChargeDialog } from "@/components/order/staff-charge";
import { CorrectReadingDialog } from "@/components/order/correct-reading";
import { HandoverBlock, type Correcting } from "@/components/order/handover-block";
import { useHandoverChecks } from "@/components/order/handover-check-fields";
import { OrderPageView } from "@/components/order/order-page-view";
import { RefundOwedWarning } from "@/components/order/refund-owed";
import { RefusalMessage } from "@/components/order/refusal";
import {
  AmountField,
  field,
  Footer,
  MethodField,
  type Money,
} from "@/components/order/dialog-bits";
import { PickUpForm } from "@/components/order/pickup-form";
import { OrderSheet } from "@/components/order/sheet";
import type { Renewal } from "@/lib/renewals";
import { asksAboutReadings, type HandoverLine, type SentCheck } from "@/lib/handover-checks";
import type { ActionResult } from "@/lib/order-calls";
import { oneAtATime } from "@/lib/one-at-a-time";
import {
  holdRanOut,
  revertChoices,
  type DepositSource,
} from "@/lib/order-page";
import {
  isOnlineChannel,
  type RefusalAnswer,
  type RefusalContext,
} from "@/lib/order-refusals";
import type { OrderView, OtherOrderView } from "@/lib/order-view";
import type { OrderViewRead } from "@/lib/order-view-read";
import { moneyInputValue, parseMoney } from "@/lib/money";
import { refundOwedAgain, refundStep } from "@/lib/refund-limit";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import { isPilotHidden } from "@/lib/pilot-hide";
import type { ChargeBike } from "@/lib/staff-charges";
import { depositsTaken, pickupRefused } from "@/lib/pickup-refusal";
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
  takePayment,
  unarchiveOrder,
  unreserveOrder,
  voidStaffCharge,
  writeOffCredit,
} from "./actions";
import { cancelRental } from "./change-actions";
import { correctSetup, handoverSetup } from "./handover-actions";

type Failed = Extract<ActionResult, { ok: false }> & {
  action?: RefusalContext["action"];
  /**
   * The pickup's ticked deposit is not recorded, and staff are told: while
   * depositsTaken() is still this.
   */
  depositNotRecorded?: number;
  /** It came after its dialog was closed: it stays until this is sent again. */
  late?: string;
};

/** Where a pickup's refusal goes (lib/pickup-refusal.ts). */
type Kept = (
  refusal: RefusalAnswer,
) => Pick<ReturnType<typeof pickupRefused>, "stays"> &
  Partial<ReturnType<typeof pickupRefused>>;

type Dialog =
  | { kind: "pick_up"; rentalId: string | null }
  | { kind: "payment" }
  | { kind: "refund" }
  | { kind: "write_off" }
  | { kind: "deposit_in"; rentalId: string }
  /** `keep`: opened from an extra charge, to keep this much of it. */
  | { kind: "deposit_settle"; rentalId: string; keep?: number }
  | { kind: "add_charge" }
  | { kind: "remove_charge"; chargeId: string }
  | { kind: "revert" }
  | ({ kind: "correct" } & { record: Correcting })
  | { kind: "confirm"; step: "archive" | "unarchive" | "unreserve" | "restore" };

/** The action a dialog sends, for a late refusal: the same one sent again takes it away. */
const sends = (d: Dialog | ChangeOpen) =>
  [d.kind, "step" in d && d.step, "chargeId" in d && d.chargeId, "record" in d && d.record.inspectionId, d.kind !== "deposit_in" && "rentalId" in d && d.rentalId]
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
  customerProfile,
  renewals,
  handovers,
  mayCorrect,
  history,
  nowIso,
  depositSources,
  payments,
}: {
  slug: string;
  read: OrderViewRead;
  order: OrderView;
  /** The vehicles an extra charge can be about; none: no "Add a charge". */
  chargeBikes: ChargeBike[];
  /** An archived order: after how many days a settled one is archived by itself. */
  archiveDays: number | null;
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
  payments: { id: string; amount: number; receivedAt: string }[];
}) {
  const t = useTranslations("OrderActions");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState<Failed[]>([]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [change, setChange] = useState<ChangeOpen | null>(null);
  const [others, setOthers] = useState<Record<string, OtherOrderView[] | undefined>>({});
  const base = { slug, orderId: order.id };
  const timeStep = read.settings.time_step_minutes;

  // The shop's clock, ticking so a hold that runs out while the page is
  // open is said at once (the server settles it on the next call).
  const [now, setNow] = useState(() => new Date(nowIso));
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  const ranOut = holdRanOut(order, now);

  // The dialog open now, for an answer that comes after its own was closed.
  const openNow = useRef(dialog);
  useEffect(() => {
    openNow.current = dialog;
  });
  /** An action is sent: the refusals go, but for the late ones of other actions. */
  const clearFor = (action: string | null) =>
    setFailed((all) => all.filter((f) => f.late && f.late !== action));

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
        const { stays = false, depositNotRecorded } = kept?.(answer.refusal) ?? {};
        if (!stays) {
          const refused: Failed = {
            ...answer,
            action,
            depositNotRecorded: depositNotRecorded ? depositsTaken(order.deposits) : undefined,
            late: sent && openNow.current !== sentFrom ? sent : undefined,
          };
          setFailed((all) => [...all, refused]);
          closeIt();
        }
      }
      router.refresh();
    });
    return true;
  };


  return (
    <>
      <OrderPageView
        order={order}
        now={now}
        timeStepMinutes={timeStep}
        pending={pending}
        otherOrders={others}
        orderHref={(id) => `/${slug}/orders/${id}`}
        customerProfile={customerProfile}
        banner={
          <>
            {failed.map((f, i) => (
              <div key={f.late ?? i} className="mb-4">
                <RefusalMessage
                  refusal={f.refusal}
                  overlap={f.overlap}
                  currency={order.currency}
                  timeZone={order.timeZone}
                  action={f.action}
                  online={isOnlineChannel(order.channel)}
                />
                {f.depositNotRecorded === depositsTaken(order.deposits) && <DepositNotRecorded />}
              </div>
            ))}
            {ranOut && (
              <p
                role="status"
                data-testid="hold-ran-out"
                className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
              >
                {t("hold.ranOut")}
              </p>
            )}
            {pending && (
              <p role="status" className="sr-only">
                {t("working")}
              </p>
            )}
          </>
        }
        rentalBelow={(rental) => (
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
        )}
        asideEnd={
          <HistoryCard
            events={history}
            currency={order.currency}
            timeZone={order.timeZone}
          />
        }
        handlers={{
          onMainAction: (main) => {
            switch (main.action) {
              case "confirm":
                return void send(() => confirmOrder(base));
              case "reserve":
                // Issue 119: priced again and shown first, even unchanged.
                return setChange({ kind: "reserve", rentalId: null });
              case "pick_up":
                return setDialog({ kind: "pick_up", rentalId: main.rentalId });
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
                return setDialog({ kind: "payment" });
              case "refund":
                return setDialog({ kind: "refund" });
              case "write_off":
                return setDialog({ kind: "write_off" });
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
              return setDialog({ kind: "pick_up", rentalId });
            const kind = changeKinds[action];
            if (kind) setChange({ kind, rentalId });
          },
          onCancel: (target, choice) =>
            send(
              () =>
                target.rentalId
                  ? cancelRental(slug, order.id, target.rentalId)
                  : cancelOrder(base, {
                      by: choice?.by ?? "",
                      reason: choice?.reason ?? "",
                    }),
              undefined,
              target.rentalId ? "cancel_rental" : undefined,
            ),
          onTakePayment:
            order.status === "canceled" || order.status === "archived"
              ? undefined
              : () => setDialog({ kind: "payment" }),
          onRefund: read.may.refund ? () => setDialog({ kind: "refund" }) : undefined,
          onTakeDeposit: (rentalId) => setDialog({ kind: "deposit_in", rentalId }),
          onSettleDeposit:
            depositSources.length > 0
              ? (rentalId) => setDialog({ kind: "deposit_settle", rentalId })
              : undefined,
          onAddCharge:
            chargeBikes.length > 0 ? () => setDialog({ kind: "add_charge" }) : undefined,
          onRemoveCharge:
            read.order.status === "booked"
              ? (chargeId) => setDialog({ kind: "remove_charge", chargeId })
              : undefined,
          onKeepFromDeposit:
            depositSources.length > 0
              ? (keep) => setDialog({ kind: "deposit_settle", rentalId: "", keep })
              : undefined,
          onOtherOrdersOpen: (rentalId) => {
            if (others[rentalId]) return;
            void answered(() => otherOrders(base, rentalId), []).then((rows) =>
              setOthers((o) => ({ ...o, [rentalId]: rows })),
            );
          },
        }}
      />

      <PickUpDialog
        open={dialog?.kind === "pick_up" ? dialog : null}
        order={order}
        renewals={renewals}
        now={now}
        pending={pending}
        loadChecks={(rentalId) => handoverSetup(base, "reserved", rentalId ? [rentalId] : null)}
        onClose={() => setDialog(null)}
        onConfirm={(rentalIds, deposit, checks, kept) =>
          send(
            () => pickUp(base, rentalIds, checks),
            deposit
              ? () =>
                  send(
                    () => recordDeposit(base, { ...deposit, kind: "deposit_in" }),
                    undefined,
                    undefined,
                    undefined,
                    { kind: "deposit_in", rentalId: "" },
                  )
              : undefined,
            undefined,
            kept,
          )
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
      <MoneyDialog
        open={
          dialog?.kind === "payment" ||
          dialog?.kind === "refund" ||
          dialog?.kind === "deposit_in"
            ? dialog.kind
            : null
        }
        order={order}
        suggested={
          dialog?.kind === "refund"
            ? order.payments.credit
            : dialog?.kind === "deposit_in"
              ? (order.deposits.find((d) => d.rentalId === dialog.rentalId)?.amount ?? 0)
              : order.payments.dueNow || order.payments.dueLater
        }
        payments={dialog?.kind === "refund" ? payments : []}
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(money) =>
          send(() =>
            dialog?.kind === "refund"
              ? refundCredit(base, money)
              : dialog?.kind === "deposit_in"
                ? recordDeposit(base, { ...money, kind: "deposit_in" })
                : takePayment(base, money),
          )
        }
      />
      <AddChargeDialog
        open={dialog?.kind === "add_charge"}
        bikes={chargeBikes}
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
          send(() => voidStaffCharge(base, chargeId, why), undefined, "void_charge", kept)
        }
      />
      <SettleDepositDialog
        open={dialog?.kind === "deposit_settle"}
        keep={dialog?.kind === "deposit_settle" ? (dialog.keep ?? null) : null}
        order={order}
        sources={depositSources}
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(money) => send(() => recordDeposit(base, money))}
      />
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
          send(() =>
            step === "archive"
              ? archiveOrder(base)
              : step === "unarchive"
                ? unarchiveOrder(base)
                : step === "unreserve"
                  ? unreserveOrder(base)
                  : step === "restore"
                    ? restoreOrder(base)
                    : writeOffCredit(base, note),
          )
        }
      />
      <ChangeDialogs
        open={change}
        onClose={() => setChange(null)}
        onSent={(sentFrom) => clearFor(sends(sentFrom))}
        onDone={(sentFrom) => {
          setChange((now) => (now === sentFrom ? null : now));
          router.refresh();
        }}
        onRefusedClosed={(refused, sentFrom) => {
          setFailed((all) => [...all, { ok: false, ...refused, late: sends(sentFrom) }]);
          router.refresh();
        }}
        slug={slug}
        order={order}
        read={read}
        timeStepMinutes={timeStep}
        now={now}
      />
    </>
  );
}

// ------------------------------------------------------------ dialogs

type PickUpDialogProps = {
  open: { rentalId: string | null } | null;
  order: OrderView;
  renewals: Renewal[];
  now: Date;
  pending: boolean;
  loadChecks: (rentalId: string | null) => ReturnType<typeof handoverSetup>;
  onClose: () => void;
  onConfirm: (
    rentalIds: string[] | null,
    deposit: Money | null,
    checks: SentCheck[] | null,
    kept: Kept,
  ) => void;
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
  ...form
}: PickUpDialogProps & { rentalId: string | null }) {
  const checks = useHandoverChecks(() => loadChecks(rentalId));
  const [again, setAgain] = useState<RefusalAnswer | null>(null);
  // Closed while it was sending: the refusal shows on the page instead.
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  // The deposits taken when a ticked one was lost; one more now: recorded.
  const [lostAt, setLostAt] = useState<number | null>(null);
  const taken = depositsTaken(order.deposits);
  const depositLost = lostAt === taken;
  return (
    <>
      <PickUpForm
        {...form}
        rentalId={rentalId}
        order={order}
        checks={checks}
        onConfirm={(rentalIds, deposit, sent) => {
          setAgain(null);
          onConfirm(rentalIds, deposit, sent, (refusal) => {
            const shown = pickupRefused(refusal.reason, {
              open: open.current,
              depositTicked: deposit !== null,
              depositLost,
            });
            if (shown.stays) {
              checks.refused(refusal);
              setLostAt(shown.depositNotRecorded ? taken : null);
              if (!asksAboutReadings(refusal.reason)) setAgain(refusal);
            }
            return shown;
          });
        }}
      />
      {again && (
        <RefusalMessage
          className="mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
          refusal={again}
          currency={order.currency}
          timeZone={order.timeZone}
        />
      )}
      {depositLost && <DepositNotRecorded />}
    </>
  );
}

function DepositNotRecorded() {
  const t = useTranslations("OrderActions.pickUp");
  return (
    <p
      role="alert"
      data-testid="deposit-not-recorded"
      className="mt-2 rounded-lg border border-highlight-border bg-highlight px-3 py-2.5 text-sm font-medium text-highlight-foreground"
    >
      {t("depositNotRecorded")}
    </p>
  );
}

type MoneyKind = "payment" | "refund" | "deposit_in";

function MoneyDialog({
  open,
  ...rest
}: {
  open: MoneyKind | null;
  order: OrderView;
  suggested: number;
  payments: { id: string; amount: number; receivedAt: string }[];
  pending: boolean;
  onClose: () => void;
  onConfirm: (money: Money & { paymentId?: string | null; owedAgain?: number }) => void;
}) {
  const t = useTranslations("OrderActions.money");
  const title =
    open === "refund"
      ? t("refundTitle")
      : open === "deposit_in"
        ? t("depositTitle")
        : t("paymentTitle");
  return (
    <OrderSheet open={open !== null} onClose={rest.onClose} title={title}>
      {open && <MoneyForm kind={open} {...rest} />}
    </OrderSheet>
  );
}

function MoneyForm({
  kind,
  order,
  suggested,
  payments,
  pending,
  onClose,
  onConfirm,
}: {
  kind: MoneyKind;
  order: OrderView;
  suggested: number;
  payments: { id: string; amount: number; receivedAt: string }[];
  pending: boolean;
  onClose: () => void;
  onConfirm: (money: Money & { paymentId?: string | null; owedAgain?: number }) => void;
}) {
  const t = useTranslations("OrderActions.money");
  const f = useOrderFormat(order.currency, order.timeZone);
  const [amount, setAmount] = useState(() =>
    suggested > 0 ? moneyInputValue(suggested, order.currency) : "",
  );
  const [method, setMethod] = useState<Money["method"]>("cash");
  const [note, setNote] = useState("");
  const [paymentId, setPaymentId] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, order.currency);
  const invalid = amount !== "" && (minor === null || minor <= 0);
  // Issue 130: a refund above the credit makes the rest owed again. Said as
  // the amount is typed; the first press then asks again, and only a second
  // press of that figure sends it. Another amount (or a credit the page
  // read again) is another figure, so it asks again.
  const owed =
    kind === "refund" && minor ? refundOwedAgain(minor, order.payments.credit) : 0;
  const [askedOwed, setAskedOwed] = useState<number | null>(null);
  const step = refundStep(owed, askedOwed);
  const confirming = step === "confirm";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!minor || minor <= 0) return;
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
          ...(kind === "refund" ? { owedAgain: owed } : {}),
        });
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">
        {kind === "refund"
          ? t("creditNow", { amount: f.money(order.payments.credit) })
          : kind === "deposit_in"
            ? t("depositApart")
            : t("dueNow", {
                now: f.money(order.payments.dueNow),
                later: f.money(order.payments.dueLater),
              })}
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
      <MethodField value={method} onChange={setMethod} />
      {kind === "refund" && payments.length > 0 && (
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
            <option value="">{t("refundAny")}</option>
            {payments.map((p) => (
              <option key={p.id} value={p.id}>
                {f.money(p.amount)} · {f.short(p.receivedAt)}
              </option>
            ))}
          </select>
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
            : kind === "refund"
              ? t("refundConfirm")
              : t("record")
        }
        destructive={confirming}
        disabled={!minor || minor <= 0}
      />
    </form>
  );
}

function SettleDepositDialog({
  open,
  ...rest
}: {
  open: boolean;
  keep: number | null;
  order: OrderView;
  sources: DepositSource[];
  pending: boolean;
  onClose: () => void;
  onConfirm: (
    money: Money & { kind: "deposit_out" | "deposit_capture"; sourceId: string },
  ) => void;
}) {
  const t = useTranslations("OrderActions.deposit");
  return (
    <OrderSheet open={open} onClose={rest.onClose} title={t("title")}>
      {open && rest.sources[0] && <SettleDepositForm source={rest.sources[0]} {...rest} />}
    </OrderSheet>
  );
}

function SettleDepositForm({
  source,
  keep,
  order,
  pending,
  onClose,
  onConfirm,
}: {
  source: DepositSource;
  /** Opened from an extra charge: "keep" chosen, with what is open on it. */
  keep: number | null;
  order: OrderView;
  pending: boolean;
  onClose: () => void;
  onConfirm: (
    money: Money & { kind: "deposit_out" | "deposit_capture"; sourceId: string },
  ) => void;
}) {
  const t = useTranslations("OrderActions.deposit");
  const tM = useTranslations("OrderActions.money");
  const f = useOrderFormat(order.currency, order.timeZone);
  const [kind, setKind] = useState<"deposit_out" | "deposit_capture">(
    keep === null ? "deposit_out" : "deposit_capture",
  );
  const [amount, setAmount] = useState(() =>
    moneyInputValue(Math.min(source.left, keep ?? source.left), order.currency),
  );
  const [method, setMethod] = useState<Money["method"]>("cash");
  const [key] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, order.currency);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!minor || minor <= 0) return;
        onConfirm({
          kind,
          sourceId: source.id,
          amount: minor,
          method,
          note: null,
          idempotencyKey: key,
        });
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">
        {t("held", { amount: f.money(source.left), date: f.date(source.at) })}
      </p>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t("what")}</legend>
        {(["deposit_out", "deposit_capture"] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name="deposit-kind"
              checked={kind === k}
              onChange={() => setKind(k)}
            />
            {t(k)}
          </label>
        ))}
      </fieldset>
      <AmountField
        id="deposit-amount"
        label={tM("amount")}
        value={amount}
        onChange={setAmount}
        invalid={amount !== "" && (!minor || minor <= 0)}
      />
      {kind === "deposit_out" && <MethodField value={method} onChange={setMethod} />}
      {kind === "deposit_capture" && (
        <p className="mt-2 text-xs text-muted-foreground">{t("keptBecomesPayment")}</p>
      )}
      <Footer
        pending={pending}
        onClose={onClose}
        confirm={t(`confirm.${kind}`)}
        disabled={!minor || minor <= 0}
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
    <OrderSheet open={open !== null} onClose={rest.onClose} title={open ? t(`${open}.title`) : ""}>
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
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(step, note.trim() || null);
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(`${step}.intro`, { amount: f.money(order.payments.credit) })}
      </p>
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
      <Footer pending={pending} onClose={onClose} confirm={t(`${step}.confirm`)} />
    </form>
  );
}
