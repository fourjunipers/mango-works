"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Search, X } from "lucide-react";
import { FocusedAlert } from "@/components/focused-alert";
import { inputClass } from "@/components/form";
import { isPilotHidden } from "@/lib/pilot-hide";
import { NewOrderCouponCard } from "./coupon-card";
import { Button } from "@/components/ui/button";
import { Chip, OrderCard } from "@/components/order/bits";
import { CustomerPicker } from "@/components/order/customer-picker";
import { DateTimePicker } from "@/components/order/date-time-picker";
import { NextPickup } from "@/components/order/next-pickup";
import { useOrderFormat } from "@/components/order/format";
import { FreeNumber, LineCount } from "@/components/order/line-count";
import { RefusalMessage } from "@/components/order/refusal";
import type { ActionResult } from "@/lib/order-calls";
import {
  applyToAll,
  defaultDates,
  newLineDates,
  type DraftLine,
  type NewOrderDraft,
  type PricedDraft,
} from "@/lib/new-order-draft";
import { keptOf, unitsOnOtherLines } from "@/lib/bike-list";
import { holdUntil, saveState } from "@/lib/free-count";
import type { CountAnswer } from "@/lib/free-count-data";
import { searchKeys } from "@/lib/list-keys";
import { recountWhileShort } from "@/lib/recount";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import {
  priceKey,
  saveWith,
  shownForSave,
  showsPriceAgain,
  type PriceShown,
} from "@/lib/new-order-price";
import { cn } from "@/lib/utils";
import { BikeWindow, LineBike, useBikeLists } from "./line-bike";
import { LinePrice, RefusedLine, withUnread } from "./line-price";
import { SaveButtons } from "./save-buttons";
import {
  freeCounts,
  freeForLines,
  nextPickupsOf,
  placeOrder,
  priceDraft,
  type CustomerHit,
  type PriceAnswer,
} from "./actions";

export type NewOrderProduct = {
  id: string;
  name: string;
  type: "vehicle" | "gear" | "service";
};

type Failed = Extract<ActionResult, { ok: false }>;

const field = cn(inputClass, "w-full");

/**
 * New order's screen (§9.1 layout, §9.2 answers): header with the channel
 * as a read-only badge and one quiet line with the pickup place; the
 * customer; "Search to add products"; one block per line with its pickup
 * and return first and largest; the totals with VAT once and the deposit
 * apart; Hold, Save as draft, Reserve. The price is the server's
 * (priceDraft), asked again whenever the draft changes; so is the free count
 * of each line (freeForLines), when its product, dates, quantity or vehicle do.
 */
export function NewOrderForm({
  slug,
  currency,
  locations,
  products,
  timeStepMinutes,
  holdMinutes,
  nowIso,
  mayChangePrice,
}: {
  slug: string;
  currency: string;
  locations: { id: string; name: string; timezone: string }[];
  products: NewOrderProduct[];
  timeStepMinutes: number;
  holdMinutes: number;
  nowIso: string;
  /**
   * The member may change a price (owners and managers; staff when the
   * shop allows it, staff_can_change_price): only then the pencil at a
   * line's price (§9.2 answer 8). The server and the database check again.
   */
  mayChangePrice: boolean;
}) {
  const t = useTranslations("NewOrderForm");
  const tP = useTranslations("OrderPage");
  const tB = useTranslations("BikeList");
  const router = useRouter();
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const location = locations.find((l) => l.id === locationId) ?? locations[0];
  const timeZone = location?.timezone ?? "UTC";
  const f = useOrderFormat(currency, timeZone);
  const fallback = useMemo(
    () => defaultDates(new Date(nowIso), timeZone, timeStepMinutes),
    [nowIso, timeZone, timeStepMinutes],
  );
  const [customer, setCustomer] = useState<CustomerHit | null>(null);
  const [lines, setLines] = useState<DraftLine[]>([]);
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
  // One idempotency key per draft as sent: the same draft sent again (a
  // double click, a retry after a lost answer) is answered with the first
  // order; a draft edited after that is a new order (review of PR 106, R5).
  const sent = useRef<{ draft: string; key: string } | null>(null);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const draft: NewOrderDraft = useMemo(
    () => ({
      channel: "walk_in",
      locationId,
      customerId: customer?.id ?? null,
      notes: notes.trim() || null,
      couponCode: isPilotHidden("coupons") ? null : coupon.trim() || null,
      lines,
    }),
    [locationId, customer, notes, coupon, lines],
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
  const next = lines[0] ?? fallback;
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
  const now = useNow(nowIso);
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
    ["price_over_limit", "price_unit_changed"].includes(shownPrice.reason) &&
    Boolean(lines[refusedLine]?.price && priceUnits[refusedLine]);
  const saveable = lines.length > 0 && unread.length === 0 && shownForSave(price, key) !== null;
  const priceAgain = lines.length > 0 && showsPriceAgain(price, key);

  const addLine = (product: NewOrderProduct) => {
    setLines((now) => [
      ...now,
      {
        productId: product.id,
        ...newLineDates(now, fallback),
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

  const update = (i: number, change: Partial<DraftLine>) =>
    setLines((now) => now.map((l, j) => (j === i ? { ...l, ...change } : l)));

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

  const place = (how: "hold" | "draft" | "reserve") => {
    setFailed(null);
    const asSent = JSON.stringify({ draft, how });
    if (sent.current?.draft !== asSent)
      sent.current = { draft: asSent, key: crypto.randomUUID() };
    const idempotency = sent.current.key;
    const held = price;
    const priced = key;
    start(async () => {
      // The figures shown go back with the order (issue 153); none for
      // this draft, nothing is sent (the buttons are off then anyway).
      await saveWith(held, priced, async (shown) => {
        const answer = await answered(
          () => placeOrder(slug, draft, how, idempotency, shown),
          NO_ANSWER,
        );
        if (answer.ok)
          router.push(
            `/${slug}/orders/${answer.orderId}${how === "reserve" ? "?reserved=1" : ""}`,
          );
        else {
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

  const firstVehicle = lines.findIndex(
    (l) => byId.get(l.productId)?.type === "vehicle",
  );

  return (
    <div className="@container">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
              {t("title")}
            </h1>
            <Chip>{t("notSaved")}</Chip>
          </div>
          <p
            className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.78rem] text-muted-foreground"
            data-testid="order-meta"
          >
            <label htmlFor="new-order-location" className="sr-only">
              {t("location")}
            </label>
            <select
              id="new-order-location"
              value={locationId}
              onChange={(e) => {
                setLocationId(e.target.value);
                // A bike stands at one place: none of the last place's is offered here.
                setLines((all) => all.map((l) => ({ ...l, unitId: null })));
              }}
              className="h-11 rounded-md border border-input bg-card px-2 text-sm text-foreground sm:h-9"
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <span aria-hidden>·</span>
            <span title={tP("header.channelHelp")} data-testid="order-channel">
              {tP("channel.walk_in")}
            </span>
            <span aria-hidden>·</span>
            <Link href={`/${slug}/price-check`} className="underline underline-offset-2">
              {t("priceCheck")}
            </Link>
          </p>
        </div>
      </header>

      {merged && (
        <FocusedAlert
          answer={merged}
          as="div"
          className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
        >
          <p className="break-words" data-testid="customer-merged">
            {t("customer.merged", { name: merged.name })}
          </p>
          <Button className="mt-2 h-11" onClick={() => pickCustomer(merged)}>
            {t("customer.useMerged", { name: merged.name })}
          </Button>
        </FocusedAlert>
      )}
      {failed && !merged && (
        <div className="mb-4">
          <RefusalMessage
            refusal={failed.refusal}
            overlap={failed.overlap}
            currency={currency}
            timeZone={timeZone}
          />
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 @4xl:grid-cols-[minmax(0,1fr)_19rem] @4xl:gap-4">
        <div className="flex min-w-0 flex-col gap-3 @4xl:gap-4">
          <CustomerPicker slug={slug} customer={customer} onChange={pickCustomer} />

          <OrderCard title={tP("lines.title")}>
            <ProductSearch
              slug={slug}
              products={products}
              locationId={locationId}
              dates={next}
              left={lines.length > 0 ? (counted?.answer?.next ?? {}) : {}}
              onPick={addLine}
            />
            {lines.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">{t("noLines")}</p>
            ) : (
              <ol className="mt-3 flex flex-col">
                {lines.map((l, i) => {
                  const product = byId.get(l.productId);
                  const vehicle = product?.type === "vehicle";
                  const amount = prices?.lines[i];
                  return (
                    <li
                      key={i}
                      className="border-t py-3 first:border-t-0"
                      data-testid={`new-line-${i}`}
                    >
                      <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
                        <DateTimePicker
                          id={`line-${i}-pickup`}
                          label={tP("header.pickup")}
                          value={l.pickupAt}
                          timeZone={timeZone}
                          stepMinutes={timeStepMinutes}
                          onChange={(pickupAt) => update(i, { pickupAt })}
                        />
                        <DateTimePicker
                          id={`line-${i}-return`}
                          label={tP("header.return")}
                          value={l.returnAt}
                          timeZone={timeZone}
                          stepMinutes={timeStepMinutes}
                          onChange={(returnAt) => update(i, { returnAt })}
                        />
                        {i === 0 && lines.length > 1 && (
                          <Button
                            type="button"
                            variant="link"
                            className="h-11 px-0 sm:h-8"
                            onClick={() => setLines((now) => applyToAll(now, 0))}
                          >
                            {tP("lines.applyToAll")}
                          </Button>
                        )}
                      </div>
                      <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold">{product?.name ?? "?"}</p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
                            {vehicle ? (
                              <LineBike
                                plate={l.unitId && (plates[l.unitId] ?? tB("noPlate"))}
                                kept={kept[i]}
                                slug={slug}
                                timeZone={timeZone}
                                onPress={() => setChoosing(i)}
                              />
                            ) : (
                              <>
                                <label className="flex items-center gap-1.5">
                                  {t("quantity")}
                                  <input
                                    type="number"
                                    min={1}
                                    max={1000}
                                    value={l.quantity}
                                    onChange={(e) =>
                                      update(i, {
                                        quantity: Math.max(
                                          1,
                                          Math.min(1000, Number(e.target.value) || 1),
                                        ),
                                      })
                                    }
                                    className="h-11 w-20 rounded-md border border-input bg-card px-2 sm:h-9"
                                  />
                                </label>
                                {firstVehicle >= 0 && firstVehicle < i && (
                                  <label className="flex items-center gap-1.5">
                                    {t("with")}
                                    <select
                                      value={l.parent ?? ""}
                                      onChange={(e) =>
                                        update(i, {
                                          parent:
                                            e.target.value === ""
                                              ? null
                                              : Number(e.target.value),
                                        })
                                      }
                                      className="h-11 max-w-48 rounded-md border border-input bg-card px-2 sm:h-9"
                                    >
                                      <option value="">{t("alone")}</option>
                                      {lines.slice(0, i).map((p, j) =>
                                        byId.get(p.productId)?.type === "vehicle" ? (
                                          <option key={j} value={j}>
                                            {byId.get(p.productId)?.name} ({j + 1})
                                          </option>
                                        ) : null,
                                      )}
                                    </select>
                                  </label>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <span
                            className="text-right font-semibold tabular-nums"
                            data-testid={`new-line-${i}-amount`}
                          >
                            {amount ? f.money(amount.amount) : "–"}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            className="size-11 sm:size-8"
                            aria-label={t("remove", { name: product?.name ?? "" })}
                            onClick={() => remove(i)}
                          >
                            <X aria-hidden />
                          </Button>
                        </div>
                        <div className="col-span-2 empty:hidden">
                          <LineCount
                            // A line above it removed: never that line's count.
                            count={
                              // The plate chosen says itself why it can't be had.
                              kept[i] === null && counted?.products[i] === l.productId
                                ? (counted.answer?.lines[i] ?? null)
                                : null
                            }
                            timeZone={timeZone}
                            old={!countNow}
                          />
                        </div>
                      </div>
                      <NextPickup
                        at={pickups?.key === asksKey ? pickups.at[i] : null}
                        timeZone={timeZone}
                      />
                      <LinePrice
                        // A line removed: an open field never lands on the next one.
                        key={removed}
                        index={i}
                        currency={currency}
                        unit={pricedProducts[i] === l.productId ? (priceUnits[i] ?? null) : null}
                        price={l.price ?? null}
                        mayChange={mayChangePrice}
                        onChange={(price) => update(i, { price })}
                        onUnread={onUnread}
                      />
                    </li>
                  );
                })}
              </ol>
            )}
          </OrderCard>

          {prices && (
            <div aria-busy={!current} className={cn(!current && "opacity-60")} data-testid="new-totals">
            <OrderCard title={tP("totals.title")}>
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                <dt className="font-semibold">{tP("totals.total")}</dt>
                <dd className="text-right font-semibold tabular-nums" data-testid="new-total">
                  {f.money(prices.total)}
                </dd>
                <dt className="text-muted-foreground">{tP("totals.net")}</dt>
                <dd className="text-right tabular-nums text-muted-foreground">
                  {f.money(prices.net)}
                </dd>
                {prices.vat.map((g) => (
                  <div key={g.rateBp} className="contents">
                    <dt className="text-muted-foreground">
                      {tP(prices.taxInclusive ? "totals.vatIncluded" : "totals.vatAdded", {
                        rate: f.percent(g.rateBp),
                      })}
                    </dt>
                    <dd className="text-right tabular-nums text-muted-foreground">
                      {f.money(g.amount)}
                    </dd>
                  </div>
                ))}
                {/* Already in the total and the lines: said, not taken off again. */}
                {prices.returning > 0 && (
                  <>
                    <dt className="text-muted-foreground">{t("returningDiscount")}</dt>
                    <dd className="text-right tabular-nums text-muted-foreground" data-testid="new-returning">
                      −{f.money(prices.returning)}
                    </dd>
                  </>
                )}
                {prices.deposit > 0 && (
                  <>
                    <dt className="text-muted-foreground">{tP("totals.deposit")}</dt>
                    <dd className="text-right tabular-nums text-muted-foreground" data-testid="new-deposit">
                      {f.money(prices.deposit)}
                    </dd>
                  </>
                )}
              </dl>
              {prices.charges.length > 1 && (
                <div className="mt-3 border-t pt-2" data-testid="new-schedule">
                  <h3 className="mb-1 text-sm font-semibold">{t("schedule")}</h3>
                  <ul className="text-sm">
                    {prices.charges.map((c, i) => (
                      <li key={i} className="flex justify-between gap-2">
                        <span>
                          {c.kind === "booking" || c.line === null
                            ? t("atBooking")
                            : t("monthOf", {
                                name: byId.get(lines[c.line]?.productId ?? "")?.name ?? "",
                                n: c.month ?? i + 1,
                              }) +
                              " · " +
                              t("dueOn", { date: f.date(c.dueAt) })}
                        </span>
                        <span className="tabular-nums">{f.money(c.total)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </OrderCard>
            </div>
          )}
          {priceRefused && shownPrice?.ok === false && (
            <RefusedLine
              index={refusedLine}
              name={byId.get(lines[refusedLine].productId)?.name ?? ""}
              reason={shownPrice.reason}
              price={lines[refusedLine].price ?? null}
              unit={priceUnits[refusedLine] ?? null}
              currency={currency}
            />
          )}
          {shownPrice && !shownPrice.ok && current && !merged && !priceRefused && (
            <RefusalMessage
              refusal={{ ok: false, reason: shownPrice.reason }}
              currency={currency}
              timeZone={timeZone}
              className="rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
              quiet
            />
          )}
          {priceAgain && (
            <Button
              variant="outline"
              className="h-11 self-start"
              data-testid="new-price-again"
              onClick={() => setRound((n) => n + 1)}
            >
              {t("priceAgain")}
            </Button>
          )}
        </div>

        <aside className="flex flex-col gap-3 @4xl:gap-4">
          <NewOrderCouponCard
            value={coupon}
            onChange={setCoupon}
            outcome={
              prices?.coupon
                ? {
                    applied: prices.coupon.applied,
                    amountText: f.money(prices.coupon.amount),
                  }
                : null
            }
          />
          <OrderCard title={tP("notes.title")}>
            <label htmlFor="new-notes" className="sr-only">
              {tP("notes.title")}
            </label>
            <textarea
              id="new-notes"
              rows={3}
              maxLength={2000}
              className={cn(field, "h-auto py-2")}
              value={notes}
              placeholder={t("notesHelp")}
              onChange={(e) => setNotes(e.target.value)}
            />
          </OrderCard>
          <SaveButtons
            saveable={!pending && saveable}
            customerMissing={!customer && lines.length > 0}
            state={{ ...save, can: save.can && kept.every((k) => k === null) }}
            // Past midnight the time alone would say the wrong day.
            holdEnds={
              f.date(holdEnds) === f.date(now.toISOString()) ? f.time(holdEnds) : f.when(holdEnds)
            }
            plateChosen={lines.some((l) => l.unitId !== null)}
            onPlace={place}
          />
        </aside>
      </div>
      {choosing !== null && lines[choosing] && (
        <BikeWindow
          name={byId.get(lines[choosing].productId)?.name ?? ""}
          answer={bikes.of(lines[choosing])}
          chosen={lines[choosing].unitId}
          onOtherLines={unitsOnOtherLines(lines, choosing)}
          slug={slug}
          currency={currency}
          timeZone={timeZone}
          onPick={(bike) => {
            if (bike) setPlates((all) => ({ ...all, [bike.unitId]: bike.name }));
            update(choosing, { unitId: bike?.unitId ?? null });
          }}
          onAgain={bikes.readAgain}
          onClose={() => setChoosing(null)}
        />
      )}
    </div>
  );
}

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

// ------------------------------------------------------------ search to add

function ProductSearch({
  slug,
  products,
  locationId,
  dates,
  left,
  onPick,
}: {
  slug: string;
  products: NewOrderProduct[];
  locationId: string;
  dates: { pickupAt: string; returnAt: string };
  /** Of models already on this order: what its lines leave free. */
  left: Record<string, number | null>;
  onPick: (p: NewOrderProduct) => void;
}) {
  const t = useTranslations("NewOrderForm");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [free, setFree] = useState<Record<string, number | null>>({});
  const input = useRef<HTMLInputElement>(null);
  const productKeys = searchKeys("product-results");

  useEffect(() => {
    let live = true;
    void answered(() => freeCounts(slug, locationId, dates.pickupAt, dates.returnAt), {}).then(
      (counts) => live && setFree(counts),
    );
    return () => {
      live = false;
    };
  }, [slug, locationId, dates.pickupAt, dates.returnAt]);

  const q = query.trim().toLocaleLowerCase();
  const shown = products
    .filter((p) => (q ? p.name.toLocaleLowerCase().includes(q) : true))
    .slice(0, 12);

  return (
    <div className="relative">
      <label htmlFor="product-search" className="sr-only">
        {t("searchProducts")}
      </label>
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          ref={input}
          id="product-search"
          type="search"
          autoComplete="off"
          className={cn(field, "pl-9")}
          placeholder={t("searchProducts")}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={productKeys.onInputKeyDown}
        />
      </div>
      {open && shown.length > 0 && (
        <ul
          id="product-results"
          aria-label={t("results")}
          onKeyDown={(e) => productKeys.onListKeyDown(e, input.current)}
          className="mt-1 max-h-72 overflow-y-auto rounded-md border bg-card"
        >
          {shown.map((p) => {
            const count = p.id in left ? left[p.id] : free[p.id];
            return (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted"
                  onClick={() => {
                    onPick(p);
                    setQuery("");
                    setOpen(false);
                  }}
                >
                  <span className="min-w-0 break-words">{p.name}</span>
                  <FreeNumber count={count} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
