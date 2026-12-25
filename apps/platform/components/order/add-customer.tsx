"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { CustomerHit } from "@/app/[tenant]/new-order/actions";
import { addOrderCustomer } from "@/app/[tenant]/orders/[id]/customer-actions";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import { oneAtATime } from "@/lib/one-at-a-time";
import { useReadAgain } from "@/lib/use-read-again";
import type { ActionResult } from "@/lib/order-calls";
import { mayAddCustomer } from "@/lib/order-customer";
import type { RefusalAnswer } from "@/lib/order-refusals";
import type { OrderView } from "@/lib/order-view";
import { CustomerPicker } from "./customer-picker";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";

/** What opened the sheet: the card's button, or a pickup that lacks a customer. */
export type AddCustomerFrom = "card" | "pickup";

/** How long the sheet waits for its answer, and can't be closed (ms). */
const SAVE_WITHIN = 30_000;

/**
 * "Add customer" on an order that has none: New order's search and new
 * customer, then one button that puts the picked one on the order, so a "Do
 * not rent" is seen before it is pressed. Every refusal stays in the sheet
 * with the customer still picked, and the page is read again after each; with
 * no answer only if there is a connection, or the sheet would be gone.
 */
export function AddCustomerSheet({
  open,
  slug,
  order,
  onClose,
}: {
  open: AddCustomerFrom | null;
  slug: string;
  order: OrderView;
  onClose: () => void;
}) {
  const t = useTranslations("AddCustomer");
  const [sending, setSending] = useState(false);
  const readAgain = useReadAgain();
  // The button that opened it goes once the order has a customer: the card
  // then takes the focus, after the sheet has given it back.
  const toCard = useRef(false);
  const hasCustomer = order.customer !== null;
  useEffect(() => {
    if (open !== null) toCard.current = false;
    else if (hasCustomer && toCard.current) {
      toCard.current = false;
      document.getElementById("order-customer")?.focus();
    }
  }, [open, hasCustomer]);
  // The sheet says "closed" once more after a save closed it: never set back here.
  const close = () => {
    if (hasCustomer) toCard.current = true;
    onClose();
    readAgain.ifOld();
  };
  return (
    <OrderSheet open={open !== null} onClose={close} title={t("open")} locked={sending}>
      {open && (
        <AddCustomerBody
          from={open}
          slug={slug}
          order={order}
          sending={sending}
          onSending={setSending}
          readAgain={readAgain}
          onDone={() => {
            toCard.current = true;
            onClose();
          }}
          onClose={close}
        />
      )}
    </OrderSheet>
  );
}

/** Drawn only while the sheet is open: it starts fresh each time. */
function AddCustomerBody({
  onSending,
  readAgain,
  onDone,
  ...rest
}: Pick<AddCustomerViewProps, "from" | "slug" | "order" | "sending" | "onClose"> & {
  onSending: (sending: boolean) => void;
  readAgain: ReturnType<typeof useReadAgain>;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState<CustomerHit | null>(null);
  const [refusal, setRefusal] = useState<RefusalAnswer | null>(null);
  const [lostId, setLostId] = useState<string | null>(null);
  // Two quick taps send it once.
  const [gate] = useState(oneAtATime);
  return (
    <AddCustomerView
      {...rest}
      picked={picked}
      refusal={refusal}
      lostId={lostId}
      onPick={(next) => {
        setRefusal(null);
        setPicked(next);
      }}
      onAdd={() => {
        if (!picked || !gate.take()) return;
        const { id } = picked;
        setRefusal(null);
        onSending(true);
        void answered<ActionResult>(
          () => addOrderCustomer(rest.slug, rest.order.id, id),
          NO_ANSWER,
          SAVE_WITHIN,
        ).then((answer) => {
          gate.release();
          onSending(false);
          if (answer.ok) onDone();
          else {
            setRefusal(answer.refusal);
            if (answer.refusal.reason === "no_answer") {
              setLostId(id);
              readAgain.later();
              return readAgain.ifOld();
            }
          }
          readAgain.now();
        });
      }}
    />
  );
}

export type AddCustomerViewProps = {
  from: AddCustomerFrom;
  slug: string;
  /** As last read: a customer on it was added since the sheet was opened. */
  order: OrderView;
  picked: CustomerHit | null;
  refusal: RefusalAnswer | null;
  /** The customer whose save got no answer. */
  lostId: string | null;
  sending: boolean;
  onPick: (customer: CustomerHit | null) => void;
  onAdd: () => void;
  onClose: () => void;
};

/** The refusals this sheet has its own words for. */
const OWN_WORDS = {
  no_answer: "noAnswer",
  coupon_used_up: "couponUsedUp",
  order_closed: "closed",
  hold_expired: "holdExpired",
} as const;
const hasOwnWords = (reason: string): reason is keyof typeof OWN_WORDS => reason in OWN_WORDS;

const refused = "mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive";
const told = "rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground";

/** The sheet as it stands: drawn from what it is given, for its tests too. */
export function AddCustomerView({
  from,
  slug,
  order,
  picked,
  refusal,
  lostId,
  sending,
  onPick,
  onAdd,
  onClose,
}: AddCustomerViewProps) {
  const t = useTranslations("AddCustomer");
  const tC = useTranslations("NewOrderForm.customer");
  const tOrder = useTranslations("OrderActions");
  const there = order.customer;
  const closed = !there && !mayAddCustomer(order);

  // Nothing more to do here: someone is on the order, or it was closed.
  if (there || closed || refusal?.reason === "customer_there") {
    const words = there
      ? t(there.id === lostId ? "saved" : "there", { name: there.name })
      : t(closed ? "closed" : "thereUnread");
    return (
      <>
        <FocusedAlert answer={words} className={`${told} break-words`}>
          {words}
        </FocusedAlert>
        <Button type="button" className="mt-4 h-11 w-full sm:h-9 sm:w-auto" onClick={onClose}>
          {tOrder("back")}
        </Button>
      </>
    );
  }

  const merged =
    refusal?.reason === "customer_merged"
      ? ((refusal.mergedInto as CustomerHit | undefined) ?? null)
      : null;
  return (
    <>
      {from === "pickup" && (
        <p className={`${told} mb-3`} data-testid="pickup-needs-customer">
          {t("pickup")}
        </p>
      )}
      {/* While it is sent, the customer picked is the one that goes. */}
      <fieldset disabled={sending} className="min-w-0">
        <CustomerPicker slug={slug} customer={picked} onChange={onPick} help={t("help")} />
      </fieldset>
      {merged ? (
        <FocusedAlert answer={refusal} as="div" className={`${told} mt-3`}>
          <p className="break-words" data-testid="customer-merged">
            {tC("merged", { name: merged.name })}
          </p>
          <Button type="button" className="mt-2 h-11" onClick={() => onPick(merged)}>
            {tC("useMerged", { name: merged.name })}
          </Button>
        </FocusedAlert>
      ) : refusal && hasOwnWords(refusal.reason) ? (
        <FocusedAlert answer={refusal} className={refused}>
          {t(OWN_WORDS[refusal.reason])}
        </FocusedAlert>
      ) : refusal ? (
        <RefusalMessage
          className={refused}
          refusal={refusal}
          currency={order.currency}
          timeZone={order.timeZone}
        />
      ) : null}
      <Button
        type="button"
        className="mt-4 h-11 w-full sm:h-9 sm:w-auto"
        data-testid="add-to-order"
        disabled={!picked || sending}
        onClick={onAdd}
      >
        {t("confirm")}
      </Button>
      {sending && (
        <p role="status" className="sr-only">
          {tOrder("working")}
        </p>
      )}
    </>
  );
}
