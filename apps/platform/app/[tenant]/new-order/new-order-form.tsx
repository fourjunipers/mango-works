"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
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
import { LineCount } from "@/components/order/line-count";
import { ProductSearch } from "@/components/order/product-search";
import { RefusalMessage } from "@/components/order/refusal";
import { applyToAll } from "@/lib/new-order-draft";
import { cn } from "@/lib/utils";
import { BikeWindow, LineBike } from "./line-bike";
import { LineExtra } from "./line-extra";
import { LinePrice, RefusedLine } from "./line-price";
import { holdEndsText, SaveButtons } from "./save-buttons";
import { useNewOrder, type NewOrderProps } from "./use-new-order";

const field = cn(inputClass, "w-full");

/**
 * New order's screen (§9.1 layout, §9.2 answers): header with the channel
 * as a read-only badge and one quiet line with the pickup place; the
 * customer; "Search to add products"; one block per line with its pickup
 * and return first and largest; the totals with VAT once and the deposit
 * apart; Hold, Save as draft, Reserve. What was typed, the server's price and
 * the free counts are useNewOrder()'s.
 */
export function NewOrderForm(props: NewOrderProps) {
  const { slug, currency, locations, products, timeStepMinutes, mayChangePrice } = props;
  const t = useTranslations("NewOrderForm");
  const tP = useTranslations("OrderPage");
  const tB = useTranslations("BikeList");
  const order = useNewOrder({
    ...props,
    couponCode: !isPilotHidden("coupons"),
    datesOf: "first_line",
  });
  const { timeZone, lines, byId, customer, pickCustomer, merged, update, prices, noPrice, choice, failed } = order;
  const f = useOrderFormat(currency, timeZone);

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
              value={order.locationId}
              onChange={(e) => order.setLocation(e.target.value)}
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
              locationId={order.locationId}
              dates={order.dates}
              left={order.left}
              onPick={order.addLine}
            />
            {lines.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">{t("noLines")}</p>
            ) : (
              <ol className="mt-3 flex flex-col">
                {lines.map((l, i) => {
                  const product = byId.get(l.productId);
                  const vehicle = product?.type === "vehicle";
                  const its = order.lineOf(i);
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
                            onClick={() => order.setLines((now) => applyToAll(now, 0))}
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
                        </div>
                        <div className="flex items-center gap-1">
                          <span
                            className="text-right font-semibold tabular-nums"
                            data-testid={`new-line-${i}-amount`}
                          >
                            {its.amount !== null ? f.money(its.amount) : "–"}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            className="size-11 sm:size-8"
                            aria-label={t("remove", { name: product?.name ?? "" })}
                            onClick={() => order.remove(i)}
                          >
                            <X aria-hidden />
                          </Button>
                        </div>
                        <div className="col-span-2 empty:hidden">
                          <LineCount count={its.count} timeZone={timeZone} old={its.countOld} />
                        </div>
                      </div>
                      <NextPickup at={its.nextPickup} timeZone={timeZone} />
                      <LinePrice
                        // A line removed: an open field never lands on the next one.
                        key={order.removed}
                        index={i}
                        currency={currency}
                        unit={its.priceUnit}
                        price={l.price ?? null}
                        mayChange={mayChangePrice}
                        onChange={(price) => update(i, { price })}
                        onUnread={order.onUnread}
                      />
                    </li>
                  );
                })}
              </ol>
            )}
          </OrderCard>

          {prices && (
            <div aria-busy={!order.current} className={cn(!order.current && "opacity-60")} data-testid="new-totals">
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
            <Button
              variant="outline"
              className="h-11 self-start"
              data-testid="new-price-again"
              onClick={order.priceAgain}
            >
              {t("priceAgain")}
            </Button>
          )}
        </div>

        <aside className="flex flex-col gap-3 @4xl:gap-4">
          <NewOrderCouponCard
            value={order.coupon}
            onChange={order.setCoupon}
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
              value={order.notes}
              placeholder={t("notesHelp")}
              onChange={(e) => order.setNotes(e.target.value)}
            />
          </OrderCard>
          <SaveButtons
            saveable={!order.pending && order.priced}
            customerMissing={!customer && lines.length > 0}
            state={order.save}
            holdEnds={holdEndsText(f, order.holdEnds, order.now)}
            plateChosen={lines.some((l) => l.unitId !== null)}
            onPlace={order.place}
          />
        </aside>
      </div>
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
    </div>
  );
}
