"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/form";
import {
  ChangeDialogs,
  type ChangeKind,
  type ChangeOpen,
} from "@/components/order/change-dialogs";
import { useOrderFormat } from "@/components/order/format";
import {
  HistoryCard,
  type HistoryEntry,
} from "@/components/order/history-card";
import { OrderPageView } from "@/components/order/order-page-view";
import { RefundOwedWarning } from "@/components/order/refund-owed";
import { RefusalMessage } from "@/components/order/refusal";
import { OrderSheet } from "@/components/order/sheet";
import type { ActionResult } from "@/lib/order-calls";
import {
  holdRanOut,
  revertChoices,
  type DepositSource,
} from "@/lib/order-page";
import { isOnlineChannel, type RefusalContext } from "@/lib/order-refusals";
import { depositStatus, type OrderView, type OtherOrderView } from "@/lib/order-view";
import type { OrderViewRead } from "@/lib/order-view-read";
import { moneyInputValue, parseMoney } from "@/lib/money";
import { refundOwedAgain, refundStep } from "@/lib/refund-limit";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import { isPilotHidden } from "@/lib/pilot-hide";
import { cn } from "@/lib/utils";
import {
  archiveOrder,
  cancelOrder,
  confirmOrder,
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
  writeOffCredit,
} from "./actions";
import { cancelRental } from "./change-actions";

type Failed = Extract<ActionResult, { ok: false }> & {
  action?: RefusalContext["action"];
};

type Dialog =
  | { kind: "pick_up"; rentalId: string | null }
  | { kind: "payment" }
  | { kind: "refund" }
  | { kind: "write_off" }
  | { kind: "deposit_in"; rentalId: string }
  | { kind: "deposit_settle"; rentalId: string }
  | { kind: "revert" }
  | { kind: "confirm"; step: "archive" | "unarchive" | "unreserve" | "restore" };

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
  history,
  nowIso,
  depositSources,
  payments,
}: {
  slug: string;
  read: OrderViewRead;
  order: OrderView;
  history: HistoryEntry[];
  nowIso: string;
  depositSources: DepositSource[];
  payments: { id: string; amount: number; receivedAt: string }[];
}) {
  const t = useTranslations("OrderActions");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState<Failed | null>(null);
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

  const send = (
    call: () => Promise<ActionResult>,
    after?: () => void,
    action?: RefusalContext["action"],
  ) => {
    setFailed(null);
    start(async () => {
      const answer = await answered(call, NO_ANSWER);
      if (answer.ok) {
        setDialog(null);
        after?.();
      } else {
        setFailed({ ...answer, action });
        setDialog(null);
      }
      router.refresh();
    });
  };


  return (
    <>
      <OrderPageView
        order={order}
        now={now}
        timeStepMinutes={timeStep}
        otherOrders={others}
        orderHref={(id) => `/${slug}/orders/${id}`}
        banner={
          <>
            {failed && (
              <div className="mb-4">
                <RefusalMessage
                  refusal={failed.refusal}
                  overlap={failed.overlap}
                  currency={order.currency}
                  timeZone={order.timeZone}
                  action={failed.action}
                  online={isOnlineChannel(order.channel)}
                />
              </div>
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
            {pending && (
              <p role="status" className="sr-only">
                {t("working")}
              </p>
            )}
          </>
        }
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
                return send(() => confirmOrder(base));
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
        pending={pending}
        onClose={() => setDialog(null)}
        onConfirm={(rentalIds, deposit) =>
          send(
            () => pickUp(base, rentalIds),
            deposit
              ? () =>
                  send(() =>
                    recordDeposit(base, { ...deposit, kind: "deposit_in" }),
                  )
              : undefined,
          )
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
      <SettleDepositDialog
        open={dialog?.kind === "deposit_settle"}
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
        onDone={() => {
          setChange(null);
          setFailed(null);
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

const field = cn(inputClass, "w-full");

function Footer({
  pending,
  onClose,
  confirm,
  disabled,
  destructive,
}: {
  pending: boolean;
  onClose: () => void;
  confirm: string;
  disabled?: boolean;
  /** A confirm that has consequences said above it (issue 130). */
  destructive?: boolean;
}) {
  const t = useTranslations("OrderActions");
  return (
    <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={onClose}>
        {t("back")}
      </Button>
      <Button
        type="submit"
        variant={destructive ? "destructive" : "default"}
        className="h-11 sm:h-9"
        disabled={pending || disabled}
      >
        {confirm}
      </Button>
    </div>
  );
}

type Money = {
  amount: number;
  method: "cash" | "transfer" | "other";
  note: string | null;
  idempotencyKey: string;
};

function MethodField({
  value,
  onChange,
}: {
  value: Money["method"];
  onChange: (m: Money["method"]) => void;
}) {
  const t = useTranslations("OrderPage.payments.method");
  const tA = useTranslations("OrderActions.money");
  return (
    <fieldset className="mt-3">
      <legend className="mb-1 text-sm font-medium">{tA("method")}</legend>
      <div className="flex flex-wrap gap-2">
        {(["cash", "transfer", "other"] as const).map((m) => (
          <label
            key={m}
            className="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm has-checked:border-primary"
          >
            <input
              type="radio"
              name="method"
              value={m}
              checked={value === m}
              onChange={() => onChange(m)}
            />
            {t(m)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AmountField({
  id,
  label,
  value,
  onChange,
  invalid,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
}) {
  const t = useTranslations("OrderActions.money");
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        className={field}
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {invalid && (
        <p className="mt-1 text-xs text-destructive">{t("amountInvalid")}</p>
      )}
    </div>
  );
}

function PickUpDialog({
  open,
  order,
  pending,
  onClose,
  onConfirm,
}: {
  open: { rentalId: string | null } | null;
  order: OrderView;
  pending: boolean;
  onClose: () => void;
  onConfirm: (rentalIds: string[] | null, deposit: Money | null) => void;
}) {
  const t = useTranslations("OrderActions.pickUp");
  return (
    <OrderSheet open={open !== null} onClose={onClose} title={t("title")}>
      {open && (
        <PickUpForm
          rentalId={open.rentalId}
          order={order}
          pending={pending}
          onClose={onClose}
          onConfirm={onConfirm}
        />
      )}
    </OrderSheet>
  );
}

/** Drawn only while the sheet is open, so it starts fresh each time. */
function PickUpForm({
  rentalId,
  order,
  pending,
  onClose,
  onConfirm,
}: {
  rentalId: string | null;
  order: OrderView;
  pending: boolean;
  onClose: () => void;
  onConfirm: (rentalIds: string[] | null, deposit: Money | null) => void;
}) {
  const t = useTranslations("OrderActions.pickUp");
  const tM = useTranslations("OrderActions.money");
  const f = useOrderFormat(order.currency, order.timeZone);
  const rentals = order.rentals.filter(
    (r) => r.stage === "reserved" && (!rentalId || r.id === rentalId),
  );
  const owed = order.deposits.filter(
    (d) => rentals.some((r) => r.id === d.rentalId) && depositStatus(d).owed,
  );
  const depositTotal = owed.reduce((s, d) => s + d.amount, 0);
  const [take, setTake] = useState(true);
  const [amount, setAmount] = useState(() =>
    moneyInputValue(depositTotal, order.currency),
  );
  const [method, setMethod] = useState<Money["method"]>("cash");
  const [key] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, order.currency);
  const invalid = take && depositTotal > 0 && (minor === null || minor <= 0);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) return;
        onConfirm(
          rentalId ? [rentalId] : null,
          take && depositTotal > 0 && minor
            ? { amount: minor, method, note: null, idempotencyKey: key }
            : null,
        );
      }}
    >
      <ul className="flex flex-col gap-1 text-sm">
        {rentals.map((r) => (
          <li key={r.id}>
            <span className="font-medium">{r.productName}</span>
            {r.plate && <span className="ml-1.5 font-mono text-xs">{r.plate}</span>}
            <span className="block text-xs text-muted-foreground">
              {t("booked", { from: f.when(r.pickupAt), to: f.when(r.returnAt) })}
            </span>
          </li>
        ))}
      </ul>
      {depositTotal > 0 ? (
        <div className="mt-4 rounded-lg border p-3">
          <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={take}
              onChange={(e) => setTake(e.target.checked)}
            />
            {t("takeDeposit", { amount: f.money(depositTotal) })}
          </label>
          {take && (
            <div className="mt-2">
              <AmountField
                id="pickup-deposit"
                label={tM("amount")}
                value={amount}
                onChange={setAmount}
                invalid={invalid}
              />
              <MethodField value={method} onChange={setMethod} />
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">{t("depositApart")}</p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">{t("noDeposit")}</p>
      )}
      <Footer pending={pending} onClose={onClose} confirm={t("confirm")} disabled={invalid} />
    </form>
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
  order,
  pending,
  onClose,
  onConfirm,
}: {
  source: DepositSource;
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
  const [kind, setKind] = useState<"deposit_out" | "deposit_capture">("deposit_out");
  const [amount, setAmount] = useState(() => moneyInputValue(source.left, order.currency));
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
  pending,
  onClose,
  onConfirm,
}: {
  step: Step;
  order: OrderView;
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
