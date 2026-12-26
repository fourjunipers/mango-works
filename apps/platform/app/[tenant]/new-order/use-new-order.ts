"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { SearchProduct } from "@/components/order/product-search";
import { keptOf, unitsOnOtherLines } from "@/lib/bike-list";
import { holdUntil, saveState } from "@/lib/free-count";
import type { CountAnswer } from "@/lib/free-count-data";
import {
  defaultDates,
  newLineDates,
  type NewOrderDraft,
  type PricedDraft,
} from "@/lib/new-order-draft";
import {
  priceKey,
  saveWith,
  shownForSave,
  showsPriceAgain,
  type PriceShown,
} from "@/lib/new-order-price";
import { afterAnswer, keyFor, opensPayment, type Placing, type SentOrder } from "@/lib/new-order-key";
import { datesShown, draftLineOf, movedDates, type OrderDates, type SheetLine } from "@/lib/new-order-sheet";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import type { ActionResult } from "@/lib/order-calls";
import { recountWhileShort } from "@/lib/recount";
import {
  freeForLines,
  nextPickupsOf,
  placeOrder,
  priceDraft,
  type CustomerHit,
  type PriceAnswer,
} from "./actions";
import { useBikeLists } from "./line-bike";
import { withUnread } from "./line-price";

export type Failed = Extract<ActionResult, { ok: false }>;

export type NewOrderProps = {
  slug: string;
  currency: string;
  locations: { id: string; name: string; timezone: string }[];
  products: SearchProduct[];
  timeStepMinutes: number;
  holdMinutes: number;
  nowIso: string;
  /**
   * The member may change a price (owners and managers; staff when the
   * shop allows it, staff_can_change_price): only then the pencil at a
   * line's price (§9.2 answer 8). The server and the database check again.
   */
  mayChangePrice: boolean;
  /** The shop saves an order short (allow_overbooking). */
  overbooks: boolean;
};

/**
 * An order that isn't saved yet: what was typed, the server's price and free
 * counts for it, and Reserve, Hold and Save as draft. New order's form and
 * the order page's sheet (one-order-page.md, K1) are two screens of this one
 * state. The price is the server's (priceDraft), asked again whenever the
 * draft changes; so is the free count of each line (freeForLines), when its
 * product, dates, quantity or vehicle do.
 */
export function useNewOrder({
  slug,
  locations,
  products,
  timeStepMinutes,
  holdMinutes,
  nowIso,
  couponCode,
  datesOf,
}: Omit<NewOrderProps, "currency" | "mayChangePrice" | "overbooks"> & {
  /** False while coupons are hidden: no code is sent. */
  couponCode: boolean;
  /**
   * Whose dates a new line gets: the first line's (the form), or the order's
   * own, which stand at its top before there is any line (the sheet).
   */
  datesOf: "first_line" | "order";
}) {
  const router = useRouter();
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const location = locations.find((l) => l.id === locationId) ?? locations[0];
  const timeZone = location?.timezone ?? "UTC";
  const now = useNow(nowIso);
  // The clock's: a page left open starts no rental in the past.
  const clock = defaultDates(now, timeZone, timeStepMinutes);
  const [customer, setCustomer] = useState<CustomerHit | null>(null);
  const [lines, setLines] = useState<SheetLine[]>([]);
  // The sheet's: typed at the top (null: not touched yet), and those its first line was given.
  const [touched, setTouched] = useState<OrderDates | null>(null);
  const [held, setHeld] = useState<OrderDates | null>(null);
  const [coupon, setCoupon] = useState("");
  const [notes, setNotes] = useState("");
  // The price held, with the draft and round it priced (issue 153, D5).
  const [price, setPrice] = useState<PriceShown>(null);
  // A new round prices the same draft again: "Price again", or a Save
  // refused total_changed.
  const [round, setRound] = useState(0);
  // The lines whose price field is open with something that can't be taken.
  const [unread, setUnread] = useState<readonly number[]>([]);
  const onUnread = useCallback(
    (index: number, is: boolean) => setUnread((now) => withUnread(now, index, is)),
    [],
  );
  const [removed, setRemoved] = useState(0);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [pending, start] = useTransition();
  // One idempotency key per order (lib/new-order-key.ts): a double click, or
  // any of the buttons after a lost answer, is answered with the first order.
  const sent = useRef<SentOrder | null>(null);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const draft: NewOrderDraft = useMemo(
    () => ({
      channel: "walk_in",
      locationId,
      customerId: customer?.id ?? null,
      notes: notes.trim() || null,
      couponCode: couponCode ? coupon.trim() || null : null,
      lines: lines.map(draftLineOf),
    }),
    [locationId, customer, notes, couponCode, coupon, lines],
  );

  // How many are free for each line's own dates, and what the next line from
  // the search would find: one call for all lines, held with what it counted.
  // Declared before the price: the browser sends its calls one after another,
  // and the count is the quicker answer. Counted again for the same lines (a
  // new round), the last answer stands until the next: Reserve doesn't flicker.
  const [counted, setCounted] = useState<{
    key: string;
    products: string[];
    answer: CountAnswer | null;
  } | null>(null);
  const [countRound, setCountRound] = useState(0);
  const next: OrderDates = 
    datesOf === "order"
      ? datesShown({ touched, held, clock, lines: lines.length })
      : (lines[0] ?? clock);
  const countKey = JSON.stringify({
    slug,
    locationId,
    lines: lines.map(({ productId, pickupAt, returnAt, quantity, unitId }) => ({
      productId,
      pickupAt,
      returnAt,
      quantity,
      unitId,
    })),
    dates: { pickupAt: next.pickupAt, returnAt: next.returnAt },
  });
  useEffect(() => {
    const ask = JSON.parse(countKey);
    if (ask.lines.length === 0) return;
    let live = true;
    const id = setTimeout(() => {
      void answered(() => freeForLines(ask.slug, ask.locationId, ask.lines, ask.dates), null).then(
        (answer) => {
          if (!live) return;
          setCounted((now) =>
            // No answer to a second look: the first one stands.
            answer === null && now?.key === countKey
              ? now
              : {
                  key: countKey,
                  products: ask.lines.map((l: { productId: string }) => l.productId),
                  answer,
                },
          );
        },
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [countKey, countRound]);
  // Only the count of the lines as they stand turns a button off.
  const countNow = lines.length > 0 && counted?.key === countKey ? counted.answer : null;
  const save = saveState(countNow?.lines ?? null, countNow?.overbooking ?? false);
  // A bike can come free meanwhile, and Reserve is off until it is counted.
  const short = save.short > 0;
  useEffect(() => {
    if (!short) return;
    return recountWhileShort(() => setCountRound((n) => n + 1), document, window);
  }, [short]);
  // The bikes to choose from: of the line whose window is open, and of every
  // line that names its bike, so that one no longer free says so before Reserve.
  const [choosing, setChoosing] = useState<number | null>(null);
  const [plates, setPlates] = useState<Record<string, string | null>>({});
  const bikes = useBikeLists(
    slug,
    locationId,
    lines.filter(
      (l, i) => byId.get(l.productId)?.type === "vehicle" && (l.unitId !== null || i === choosing),
    ),
    countRound,
  );
  const kept = lines.map((l, i) => {
    const list = l.unitId === null ? undefined : bikes.of(l);
    // Not read yet: only what the form itself knows.
    const known = list?.ok
      ? list.bikes
      : [{ unitId: l.unitId ?? "", name: null, current: false, free: true, kept: null }];
    return keptOf(known, l.unitId, unitsOnOtherLines(lines, i));
  });
  const holdEnds = holdUntil(now, holdMinutes);

  const key = priceKey(draft, round);
  // The server's price, asked again (debounced) whenever the draft or the
  // round changes, and held with the key it priced.
  useEffect(() => {
    if (lines.length === 0) return;
    let live = true;
    const asked = priceKey(draft, round);
    const id = setTimeout(() => {
      void answered(() => priceDraft(slug, draft), {
        ok: false,
        reason: "no_answer",
      } as PriceAnswer).then((answer) => {
        if (live) setPrice({ key: asked, answer });
      });
    }, 300);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [slug, draft, lines.length, round]);

  // "Next pickup of this bike", asked again when a line's bike or dates
  // change, and shown only for the lines it was asked for.
  const asksKey = JSON.stringify([
    locationId,
    lines.map((l) => [l.productId, l.unitId, l.pickupAt, l.returnAt]),
  ]);
  const [pickups, setPickups] = useState<{ key: string; at: (string | null)[] } | null>(null);
  useEffect(() => {
    if (lines.length === 0) return;
    let live = true;
    const id = setTimeout(() => {
      void answered(
        () =>
          nextPickupsOf(
            slug,
            locationId,
            lines.map(({ productId, unitId, pickupAt, returnAt }) => ({
              productId,
              unitId,
              pickupAt,
              returnAt,
            })),
            products.filter((p) => p.type === "vehicle").map((p) => p.id),
          ),
        [],
      ).then((at) => live && setPickups({ key: asksKey, at }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(id);
    };
    // asksKey holds what of `lines` is asked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, products, asksKey]);

  // While the draft as it stands is being priced, the last figures stay on
  // screen, dimmed, and Save waits: Reserve, Hold and Save as draft send
  // only the figures shown for THIS draft (Mark, 15 Dec 2026, D5).
  const current = price?.key === key;
  const shownPrice = lines.length > 0 && price ? price.answer : null;
  const prices: PricedDraft | null = shownPrice?.ok ? shownPrice.priced : null;
  // The customer picked was merged into another since the page was opened:
  // said with a button that takes the other, and the draft is priced again.
  const merged: CustomerHit | null =
    (current && shownPrice && !shownPrice.ok ? shownPrice.mergedInto : null) ??
    (failed?.refusal.mergedInto as CustomerHit | undefined) ??
    null;
  const pickCustomer = (next: CustomerHit | null) => {
    setFailed(null);
    setCustomer(next);
  };
  // What each line's price is for (the pencil), and whose lines they are.
  // A price refused brings them too: its line must keep the pencil.
  const priceUnits = shownPrice?.units ?? [];
  const pricedProducts = useMemo(
    () =>
      price
        ? (JSON.parse(price.key) as { draft: NewOrderDraft }).draft.lines.map((l) => l.productId)
        : [],
    [price],
  );
  // The line whose typed price no longer fits, said by name.
  const refusedLine =
    current && shownPrice && !shownPrice.ok && typeof shownPrice.line === "number"
      ? shownPrice.line
      : -1;
  const priceRefused =
    shownPrice?.ok === false &&
    ["price_too_high", "price_unit_changed"].includes(shownPrice.reason) &&
    Boolean(lines[refusedLine]?.price && priceUnits[refusedLine]);

  /** Everything of one line that isn't in the draft itself. */
  const lineOf = (i: number) => {
    const { productId, unitId } = lines[i];
    return {
      amount: prices?.lines[i]?.amount ?? null,
      /** The bike chosen; null: any free one. `name` null: it has no plate yet. */
      bike: unitId === null ? null : { name: plates[unitId] ?? null },
      kept: kept[i],
      // A line above it removed: never that line's count. The plate chosen
      // says itself why it can't be had.
      count:
        kept[i] === null && counted?.products[i] === productId
          ? (counted.answer?.lines[i] ?? null)
          : null,
      /** The next count is being read. */
      countOld: !countNow,
      nextPickup: pickups?.key === asksKey ? pickups.at[i] : null,
      priceUnit: pricedProducts[i] === productId ? (priceUnits[i] ?? null) : null,
    };
  };

  const addLine = (product: SearchProduct) => {
    if (lines.length === 0) setHeld({ pickupAt: next.pickupAt, returnAt: next.returnAt });
    setLines((now) => [
      ...now,
      {
        productId: product.id,
        ...(datesOf === "order"
          ? { pickupAt: next.pickupAt, returnAt: next.returnAt }
          : newLineDates(now, clock)),
        quantity: 1,
        unitId: null,
        // Gear and services go with the last vehicle line, as extras (§2.2).
        parent:
          product.type === "vehicle"
            ? null
            : (() => {
                const i = now.findLastIndex(
                  (l) => byId.get(l.productId)?.type === "vehicle",
                );
                return i >= 0 ? i : null;
              })(),
      },
    ]);
  };

  const update = (i: number, change: Partial<SheetLine>) =>
    setLines((now) =>
      now.map((l, j) =>
        j !== i
          ? l
          : {
              ...l,
              ...change,
              // Typed on the line itself: its own from now on.
              ...(datesOf === "order" && (change.pickupAt || change.returnAt) ? { ownDates: true } : {}),
            },
      ),
    );

  /** The sheet: a line gives up its own dates and goes with the order's again. */
  const orderDates = (i: number) =>
    setLines((now) =>
      now.map((l, j) =>
        j === i ? { ...draftLineOf(l), pickupAt: next.pickupAt, returnAt: next.returnAt } : l,
      ),
    );

  const remove = (i: number) => {
    setRemoved((n) => n + 1);
    setLines((now) =>
      now
        .filter((_, j) => j !== i)
        .map((l) => ({
          ...l,
          parent:
            l.parent === null || l.parent === i
              ? null
              : l.parent > i
                ? l.parent - 1
                : l.parent,
        })),
    );
  };

  /** The sheet's dates at the top: a line with dates of its own keeps them. */
  const setDates = (change: Partial<OrderDates>) => {
    const to = { pickupAt: next.pickupAt, returnAt: next.returnAt, ...change };
    setTouched(to);
    setLines((now) => movedDates(now, to));
  };

  const setLocation = (id: string) => {
    setLocationId(id);
    // A bike stands at one place: none of the last place's is offered here.
    setLines((all) => all.map((l) => ({ ...l, unitId: null })));
  };

  const place = (how: Placing) => {
    setFailed(null);
    const order = keyFor(sent.current, draft, how, () => crypto.randomUUID());
    sent.current = order;
    const held = price;
    const priced = key;
    start(async () => {
      // The figures shown go back with the order (issue 153); none for
      // this draft, nothing is sent (the buttons are off then anyway).
      await saveWith(held, priced, async (shown) => {
        const answer = await answered(
          () => placeOrder(slug, draft, how, order.key, shown),
          NO_ANSWER,
        );
        if (answer.ok)
          // `reserved`: a walk-in whose pickup is now pays at once.
          router.push(
            `/${slug}/orders/${answer.orderId}${opensPayment(how, answer.found) ? "?reserved=1" : ""}`,
          );
        else {
          sent.current = afterAnswer(order, answer.refusal.reason);
          setFailed(answer);
          // The price changed since it was shown: priced again, and the
          // next Save (staff's) sends the new figures.
          if (answer.refusal.reason === "total_changed") setRound((n) => n + 1);
          // Another order came between: the lines say what is left now.
          // Never after a lost answer: the order may be saved, and would then
          // stand in its own way and keep staff from pressing again.
          if (answer.refusal.reason === "unavailable" || answer.refusal.reason === "unit_taken")
            setCountRound((n) => n + 1);
        }
      });
    });
  };

  return {
    locationId, setLocation, timeZone,
    customer, pickCustomer, merged,
    byId, lines, setLines, addLine, update, orderDates, remove, lineOf,
    /** Goes up with every line removed: an open field never lands on the next one. */
    removed,
    /** The dates the next line gets; on the sheet the order's own. */
    dates: next,
    setDates,
    /** Of models already on this order: what its lines leave free. */
    left: lines.length > 0 ? (counted?.answer?.next ?? {}) : {},
    coupon, setCoupon, notes, setNotes,
    prices,
    /** The figures are this draft's. */
    current,
    /** Why there is no price, in the place where it is said: at a line, or for the order. */
    noPrice:
      priceRefused && shownPrice?.ok === false
        ? { line: refusedLine, reason: shownPrice.reason, unit: priceUnits[refusedLine] ?? null }
        : shownPrice && !shownPrice.ok && current && !merged
          ? { line: null, reason: shownPrice.reason, unit: null }
          : null,
    onUnread,
    priceAgain:
      lines.length > 0 && showsPriceAgain(price, key) ? () => setRound((n) => n + 1) : null,
    /** The price shown is this draft's, and every price typed can be taken. */
    priced: lines.length > 0 && unread.length === 0 && shownForSave(price, key) !== null,
    /** The price is on its way; nothing is wrong. */
    pricing: lines.length > 0 && unread.length === 0 && !current,
    /** What the free count, and the bikes chosen, let through. */
    save: { ...save, can: save.can && kept.every((k) => k === null) },
    now, holdEnds,
    /** The window of one line's bikes; null: closed. */
    choice:
      choosing !== null && lines[choosing]
        ? {
            line: lines[choosing],
            answer: bikes.of(lines[choosing]),
            onOtherLines: unitsOnOtherLines(lines, choosing),
            pick: (bike: { unitId: string; name: string | null } | null) => {
              if (bike) setPlates((all) => ({ ...all, [bike.unitId]: bike.name }));
              update(choosing, { unitId: bike?.unitId ?? null });
            },
            again: bikes.readAgain,
          }
        : null,
    choose: setChoosing,
    failed, pending, place,
  };
}

export type NewOrder = ReturnType<typeof useNewOrder>;

/** The time now, a few times a minute; the server's while the page loads. */
function useNow(nowIso: string): Date {
  const [now, setNow] = useState(() => new Date(nowIso));
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 15_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);
  return now;
}
