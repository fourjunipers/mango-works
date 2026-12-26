"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
import { FocusedAlert } from "@/components/focused-alert";
import { inputClass } from "@/components/form";
import { CustomerPicker } from "@/components/order/customer-picker";
import { DateTimePicker } from "@/components/order/date-time-picker";
import type { OrderFormat } from "@/components/order/format";
import { LineCount } from "@/components/order/line-count";
import { NextPickup } from "@/components/order/next-pickup";
import { ProductSearch } from "@/components/order/product-search";
import { RefusalMessage } from "@/components/order/refusal";
import { SheetFrame } from "@/components/order/sheet/order-sheet-view";
import { SheetBar, useBarWords } from "@/components/order/sheet/sheet-bar";
import { Flat, Word } from "@/components/order/sheet/sheet-bits";
import { useSheetFormat } from "@/components/order/sheet/sheet-format";
import { SheetHead } from "@/components/order/sheet/sheet-head";
import { Small, SumRow } from "@/components/order/sheet/sheet-sum";
import { SheetWho } from "@/components/order/sheet/sheet-who";
import { Button } from "@/components/ui/button";
import type { PricedDraft } from "@/lib/new-order-draft";
import { unsavedSum, whyGrey, type UnsavedSum } from "@/lib/new-order-sheet";
import { unsavedSheet } from "@/lib/order-sheet";
import { isPilotHidden } from "@/lib/pilot-hide";
import { cn } from "@/lib/utils";
import { NewOrderCouponCard } from "./coupon-card";
import { BikeWindow, LineBike } from "./line-bike";
import { LineExtra } from "./line-extra";
import { LinePrice, RefusedLine } from "./line-price";
import { holdEndsText } from "./save-buttons";
import { useNewOrder, type NewOrder, type NewOrderProps } from "./use-new-order";

type Props = NewOrderProps & {
  /** Where the shop's tab bar is on a phone: Reserve stands above it. */
  tabBar?: "bottom" | "top";
};

/**
 * New order on the order page's sheet (one-order-page.md, K1): the empty
 * order page is where an order begins. What was typed, the prices and the
 * counts are useNewOrder()'s, as on New order's form.
 */
export function NewOrderSheet(props: Props) {
  const order = useNewOrder({
    ...props,
    couponCode: !isPilotHidden("coupons"),
    datesOf: "order",
  });
  useCursor(order.customer?.id ?? null, order.lines.length === 0);
  return <NewOrderSheetView {...props} order={order} />;
}

/**
 * The cursor stands where the next thing is typed: the customer first, then,
 * once there is one, the product search, which opens its list. Never taken
 * from a field somebody is in, and not on a touch screen, where it would
 * bring the keyboard up over the page.
 */
function useCursor(customerId: string | null, noLines: boolean) {
  const empty = useRef(noLines);
  useEffect(() => {
    empty.current = noLines;
  }, [noLines]);
  useEffect(() => {
    if (!empty.current || !window.matchMedia("(pointer: fine)").matches) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    document.getElementById(customerId === null ? "customer-search" : "product-search")?.focus();
  }, [customerId]);
}

/** What shows for an order as it stands. */
export function NewOrderSheetView({
  slug, currency, locations, products, timeStepMinutes, mayChangePrice, overbooks, tabBar, order,
}: Props & { order: NewOrder }) {
  const t = useTranslations("NewOrderForm");
  const tP = useTranslations("OrderPage");
  const tWhy = useTranslations("OrderSheet.why");
  const { timeZone, customer, pickCustomer, merged, lines, byId, prices, noPrice, choice, failed } = order;
  const f = useSheetFormat(currency, timeZone);
  const holdEnds = holdEndsText(f, order.holdEnds, order.now);
  const { main, menu } = unsavedSheet({
    customer: customer !== null,
    products: lines.length,
    priced: order.priced,
    can: order.save.can,
    short: order.save.short,
    couponsHidden: isPilotHidden("coupons"),
  });
  const grey = whyGrey({ waitsFor: main.waitsFor, customer: customer !== null, reading: order.pricing });
  const sum = prices && unsavedSum(prices, lines, order.now);
  return (
    <>
      <SheetFrame
        head={
          <SheetHead
            title={t("title")}
            status="unsaved"
            statusText={t("notSaved")}
            bar={
              <SheetBar
                main={main}
                menu={[]}
                total={sum && { kind: "to_pay", amount: sum.toPay }}
                holdEnds={holdEnds}
                f={f}
                pending={order.pending}
                tabBar={tabBar}
                why={grey && (grey === "customer" ? tP("customer.noneHelp") : tWhy(grey))}
                testId="new-reserve"
                onMain={() => order.place("reserve")}
              />
            }
          >
            <p
              className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground"
              data-testid="order-meta"
            >
              <label htmlFor="new-order-location" className="sr-only">
                {t("location")}
              </label>
              <select
                id="new-order-location"
                value={order.locationId}
                onChange={(e) => order.setLocation(e.target.value)}
                className="h-11 max-w-full rounded-md border border-input bg-card px-2 text-foreground lg:h-9"
              >
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
              <span title={tP("header.channelHelp")} data-testid="order-channel">
                {tP("channel.walk_in")}
              </span>
              <span aria-hidden>·</span>
              <Link
                href={`/${slug}/price-check`}
                className="inline-flex min-h-11 items-center underline underline-offset-2 lg:min-h-0"
              >
                {t("priceCheck")}
              </Link>
            </p>
          </SheetHead>
        }
        note={
          merged ? (
            <FocusedAlert
              answer={merged}
              as="div"
              className="rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
            >
              <p className="break-words" data-testid="customer-merged">
                {t("customer.merged", { name: merged.name })}
              </p>
              <Button className="mt-2 h-11" onClick={() => pickCustomer(merged)}>
                {t("customer.useMerged", { name: merged.name })}
              </Button>
            </FocusedAlert>
          ) : (
            failed && (
              <RefusalMessage
                refusal={failed.refusal}
                overlap={failed.overlap}
                currency={currency}
                timeZone={timeZone}
              />
            )
          )
        }
        who={
          <SheetWho
            customer={
              <Flat>
                {/* Why a customer is needed stands beside Reserve. */}
                <CustomerPicker slug={slug} customer={customer} onChange={pickCustomer} help="" focusFields />
              </Flat>
            }
            dates={
              <div className="flex flex-wrap content-start gap-x-5 gap-y-3">
                <DateTimePicker
                  id="order-pickup"
                  label={tP("header.pickup")}
                  value={order.dates.pickupAt}
                  timeZone={timeZone}
                  stepMinutes={timeStepMinutes}
                  onChange={(pickupAt) => order.setDates({ pickupAt })}
                />
                <DateTimePicker
                  id="order-return"
                  label={tP("header.return")}
                  value={order.dates.returnAt}
                  timeZone={timeZone}
                  stepMinutes={timeStepMinutes}
                  onChange={(returnAt) => order.setDates({ returnAt })}
                />
              </div>
            }
          />
        }
        lines={
          <section aria-label={tP("lines.title")}>
            <ProductSearch
              slug={slug}
              products={products}
              locationId={order.locationId}
              dates={order.dates}
              left={order.left}
              onPick={order.addLine}
              overbooks={overbooks}
              chosen={new Set(lines.flatMap((l) => l.unitId ?? []))}
            />
            <ol className="mt-2 divide-y empty:hidden">
              {lines.map((_, i) => (
                <Line
                  // A line removed: what is open on it never lands on the next one.
                  key={`${order.removed}-${i}`}
                  index={i}
                  order={order}
                  slug={slug}
                  currency={currency}
                  stepMinutes={timeStepMinutes}
                  mayChangePrice={mayChangePrice}
                  f={f}
                />
              ))}
            </ol>
          </section>
        }
        sum={
          lines.length > 0 && (
            <div className="lg:ml-auto lg:w-96">
              {prices && sum && <Sum prices={prices} sum={sum} current={order.current} f={f} />}
              {noPrice && noPrice.line !== null && (
                <RefusedLine
                  index={noPrice.line}
                  name={byId.get(lines[noPrice.line].productId)?.name ?? ""}
                  reason={noPrice.reason}
                  price={lines[noPrice.line].price ?? null}
                  unit={noPrice.unit}
                  currency={currency}
                />
              )}
              {noPrice && noPrice.line === null && (
                <RefusalMessage
                  refusal={{ ok: false, reason: noPrice.reason }}
                  currency={currency}
                  timeZone={timeZone}
                  className="rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
                  quiet
                />
              )}
              {order.priceAgain && (
                <Word data-testid="new-price-again" onClick={order.priceAgain}>
                  {t("priceAgain")}
                </Word>
              )}
              <Others order={order} menu={menu.map((m) => m.action)} holdEnds={holdEnds} f={f} />
            </div>
          )
        }
        side={
          <div>
            <label htmlFor="new-notes" className="mb-1 block text-xs text-muted-foreground">
              {tP("notes.title")}
            </label>
            <textarea
              id="new-notes"
              rows={3}
              maxLength={2000}
              className={cn(inputClass, "h-auto py-2")}
              value={order.notes}
              placeholder={t("notesHelp")}
              onChange={(e) => order.setNotes(e.target.value)}
            />
          </div>
        }
      />
      {choice && (
        <BikeWindow
          name={byId.get(choice.line.productId)?.name ?? ""}
          answer={choice.answer}
          chosen={choice.line.unitId}
          onOtherLines={choice.onOtherLines}
          slug={slug}
          currency={currency}
          timeZone={timeZone}
          onPick={choice.pick}
          onAgain={choice.again}
          onClose={() => order.choose(null)}
        />
      )}
    </>
  );
}

/**
 * One line: the product with its plate or quantity, its price with the pencil,
 * its sum and X. Its own pickup and return show once it was given some, or
 * "Change dates" was pressed (with several lines only: one line has the
 * order's); one word takes it back to the order's.
 */
function Line({
  index: i, order, slug, currency, stepMinutes, mayChangePrice, f,
}: {
  index: number;
  order: NewOrder;
  slug: string;
  currency: string;
  stepMinutes: number;
  mayChangePrice: boolean;
  f: OrderFormat;
}) {
  const t = useTranslations("NewOrderForm");
  const tP = useTranslations("OrderPage");
  const tB = useTranslations("BikeList");
  const tSheet = useTranslations("OrderSheet");
  const [datesOpen, setDatesOpen] = useState(false);
  const { timeZone, lines, byId, update } = order;
  const l = lines[i];
  const product = byId.get(l.productId);
  const its = order.lineOf(i);
  const own = datesOpen || l.ownDates;
  return (
    <li className="py-3" data-testid={`new-line-${i}`}>
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
          <p className="min-w-0 text-base font-semibold break-words">{product?.name ?? "?"}</p>
          {product?.type === "vehicle" ? (
            <LineBike
              plate={its.bike && (its.bike.name ?? tB("noPlate"))}
              kept={its.kept}
              slug={slug}
              timeZone={timeZone}
              onPress={() => order.choose(i)}
            />
          ) : (
            <LineExtra index={i} order={order} />
          )}
        </div>
        <span className="flex min-h-11 items-center font-medium tabular-nums lg:min-h-9">
          <span data-testid={`new-line-${i}-amount`}>{its.amount !== null ? f.money(its.amount) : "–"}</span>
          <Button
            type="button"
            variant="ghost"
            className="size-11 lg:size-9"
            aria-label={t("remove", { name: product?.name ?? "" })}
            onClick={() => order.remove(i)}
          >
            <X aria-hidden />
          </Button>
        </span>
      </div>
      <LineCount count={its.count} timeZone={timeZone} old={its.countOld} />
      <NextPickup at={its.nextPickup} timeZone={timeZone} />
      <div className="flex flex-wrap items-center gap-x-5">
        <LinePrice
          index={i}
          currency={currency}
          unit={its.priceUnit}
          price={l.price ?? null}
          mayChange={mayChangePrice}
          onChange={(price) => update(i, { price })}
          onUnread={order.onUnread}
          short
        />
        {!own && lines.length > 1 && (
          <Word data-testid={`new-line-${i}-dates`} onClick={() => setDatesOpen(true)}>
            {tP("rentalAction.change_dates")}
          </Word>
        )}
      </div>
      {own && (
        <div className="mt-1 flex flex-wrap items-end gap-x-5 gap-y-2">
          <DateTimePicker
            id={`line-${i}-pickup`}
            label={tP("header.pickup")}
            value={l.pickupAt}
            timeZone={timeZone}
            stepMinutes={stepMinutes}
            onChange={(pickupAt) => update(i, { pickupAt })}
          />
          <DateTimePicker
            id={`line-${i}-return`}
            label={tP("header.return")}
            value={l.returnAt}
            timeZone={timeZone}
            stepMinutes={stepMinutes}
            onChange={(returnAt) => update(i, { returnAt })}
          />
          <Word
            data-testid={`new-line-${i}-order-dates`}
            onClick={() => {
              setDatesOpen(false);
              order.orderDates(i);
            }}
          >
            {tSheet("orderDates")}
          </Word>
        </div>
      )}
    </li>
  );
}

/** Rental, deposit and, largest, what is to pay now: the same as on the saved order. */
function Sum({ prices, sum, current, f }: { prices: PricedDraft; sum: UnsavedSum; current: boolean; f: OrderFormat }) {
  const t = useTranslations("NewOrderForm");
  const tP = useTranslations("OrderPage");
  const tSheet = useTranslations("OrderSheet");
  const { rental, later, toPay } = sum;
  const whole = rental.amount === prices.total;
  const vat = prices.vat.map(
    (g) =>
      `${tP(prices.taxInclusive ? "totals.vatIncluded" : "totals.vatAdded", { rate: f.percent(g.rateBp) })} ${f.money(g.amount)}`,
  );
  return (
    <div data-testid="new-totals" aria-busy={!current} className={cn(!current && "opacity-60")}>
      <dl className="text-sm">
        <SumRow
          testId="sum-rental"
          label={tP("lines.period")}
          amount={<span data-testid={whole ? "new-total" : undefined}>{f.money(rental.amount)}</span>}
          open={rental.open}
          state={rental.later && !rental.later.more && tP("chargeStatus.dueOn", { date: f.date(rental.later.at) })}
        >
          {rental.later?.more && (
            <Small>{tSheet("nextOn", { amount: f.money(rental.later.amount), date: f.date(rental.later.at) })}</Small>
          )}
          {!whole && <Small data-testid="new-total">{tSheet("inAll", { amount: f.money(prices.total) })}</Small>}
          <Small>{vat.join(" · ")}</Small>
          {/* Already in the rental: said, not taken off again. */}
          {prices.returning > 0 && (
            <Small data-testid="new-returning">
              {t("returningDiscount")} −{f.money(prices.returning)}
            </Small>
          )}
        </SumRow>
        {prices.deposit > 0 && (
          <SumRow
            testId="sum-deposit"
            label={tP("depositRule.title")}
            amount={<span data-testid="new-deposit">{f.money(prices.deposit)}</span>}
            open
          />
        )}
        {later && (
          <SumRow
            testId="sum-later"
            label={tP("payments.dueLater")}
            state={tSheet("next", { date: f.date(later.at) })}
            amount={f.money(later.amount)}
            open={false}
          />
        )}
        <div className="mt-1 flex items-baseline justify-between gap-3 border-t pt-2">
          <dt className="text-base font-semibold">{tP("depositRule.toPay")}</dt>
          <dd className="text-2xl font-bold tabular-nums" data-testid="sheet-total">
            {f.money(toPay)}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * Hold and Save as draft, one press each, and the coupon, which is a word
 * until somebody wants it. They stay where they are while they can't be used,
 * grey, so that nothing jumps with every price that arrives.
 */
function Others({
  order, menu, holdEnds, f,
}: {
  order: NewOrder;
  /** What unsavedSheet() lets through. */
  menu: string[];
  holdEnds: string;
  f: OrderFormat;
}) {
  const t = useTranslations("NewOrderForm");
  const [discount, setDiscount] = useState(false);
  const words = useBarWords(f, holdEnds);
  const { prices } = order;
  return (
    <>
      <div className="flex flex-wrap gap-x-5 lg:justify-end">
        {menu.includes("coupon") && !discount && order.coupon === "" && (
          <Word
            data-testid="new-discount"
            onClick={() => {
              setDiscount(true);
              setTimeout(() => document.getElementById("new-coupon")?.focus(), 0);
            }}
          >
            {words.item({ action: "coupon" })}
          </Word>
        )}
        <Word
          data-testid="new-hold"
          disabled={order.pending || !menu.includes("hold")}
          onClick={() => order.place("hold")}
        >
          {words.item({ action: "hold" })}
        </Word>
        <Word
          data-testid="new-draft"
          disabled={order.pending || !menu.includes("save_draft")}
          onClick={() => order.place("draft")}
        >
          {words.item({ action: "save_draft" })}
        </Word>
      </div>
      {order.lines.some((l) => l.unitId !== null) && (
        <p className="text-xs text-muted-foreground lg:text-right">{t("draftPlate")}</p>
      )}
      {(discount || order.coupon !== "") && (
        <Flat className="mt-2">
          <NewOrderCouponCard
            value={order.coupon}
            onChange={order.setCoupon}
            outcome={
              prices?.coupon
                ? { applied: prices.coupon.applied, amountText: f.money(prices.coupon.amount) }
                : null
            }
          />
        </Flat>
      )}
    </>
  );
}
