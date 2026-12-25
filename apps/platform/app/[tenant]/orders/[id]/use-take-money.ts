"use client";

import { useEffect, useReducer, useRef } from "react";
import { stillInDoubt } from "@/lib/lost-answer";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import type { ActionResult } from "@/lib/order-calls";
import type { OrderView } from "@/lib/order-view";
import { startTake, takeStep, takeSumOf, type TakePress, type TakeSum } from "@/lib/take-money";
import { readTakeSum, takeOrderMoney } from "./actions";

/** How long the window waits for the order's numbers before it shows the page's. */
const READ_WITHIN = 8_000;

/**
 * Runs the payment window (lib/take-money.ts): reads the order each time it
 * opens, sends a press, and goes on from the answer. The page gives it its
 * turn (one call at a time) and is told what came of it.
 */
export function useTakeMoney({
  slug,
  order,
  now,
  turn,
  onStored,
  onUnsure,
  onRefused,
}: {
  slug: string;
  order: OrderView;
  now: Date;
  /** Runs one call; false: another is on its way. It takes the page's older refusals away. */
  turn: (call: () => Promise<void>) => boolean;
  /** The order has changed: the page is read again. */
  onStored: () => void;
  /** No sure answer: the page may be old. */
  onUnsure: () => void;
  /** `closed`: nobody saw it in the window, so the page says it. */
  onRefused: (answer: Extract<ActionResult, { ok: false }>, closed: boolean) => void;
}) {
  const [state, step] = useReducer(takeStep, startTake);
  const handover = useRef(false);
  const latest = useRef({ state, order, now });
  useEffect(() => {
    latest.current = { state, order, now };
  });

  const { phase, round } = state;
  const base = { slug, orderId: order.id };
  const { orderId } = base;
  useEffect(() => {
    if (phase !== "reading") return;
    void answered<TakeSum | null>(
      () => readTakeSum({ slug, orderId }, handover.current),
      null,
      READ_WITHIN,
    ).then((sum) => {
      const { order: shown, now: at } = latest.current;
      step({ type: "read", round, sum, page: takeSumOf(shown, at, handover.current) });
    });
  }, [phase, round, slug, orderId]);

  const send = (press: TakePress) => {
    turn(async () => {
      step({ type: "send", press });
      const answer = await answered<Awaited<ReturnType<typeof takeOrderMoney>>>(
        () => takeOrderMoney(base, press, handover.current),
        NO_ANSWER,
      );
      if (answer.ok) {
        step({ type: "stored", left: answer.left });
        return onStored();
      }
      const { open, doubt } = latest.current.state;
      const { reason } = answer.refusal;
      step({ type: "refused", refusal: answer.refusal, left: answer.left });
      if (stillInDoubt(reason, doubt)) return onUnsure();
      onRefused(answer, !open);
    });
  };

  return {
    state,
    /** `atHandover`: from the Pick up form, whose rental is due now. */
    open: (atHandover = false) => {
      handover.current = atHandover;
      step({ type: "open" });
    },
    close: () => step({ type: "close" }),
    send,
  };
}
