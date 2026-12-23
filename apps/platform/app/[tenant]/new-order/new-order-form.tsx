"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Search, X } from "lucide-react";
import { addCustomerDetails } from "@/app/[tenant]/customers/actions";
import { ExistingCustomers } from "@/components/customer/duplicates";
import { CustomerRefusalMessage } from "@/components/customer/refusal";
import { useExisting } from "@/components/customer/use-existing";
import { FocusedAlert } from "@/components/focused-alert";
import { inputClass } from "@/components/form";
import { isPilotHidden } from "@/lib/pilot-hide";
import { NewOrderCouponCard } from "./coupon-card";
import { Button } from "@/components/ui/button";
import { Chip, OrderCard } from "@/components/order/bits";
import { DateTimePicker } from "@/components/order/date-time-picker";
import { useOrderFormat } from "@/components/order/format";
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
import type { CustomerRefusal, CustomerValues, ExistingCustomer } from "@/lib/customers";
import { searchKeys } from "@/lib/list-keys";
import { moneyInputValue, parseMoney } from "@/lib/money";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import {
  priceKey,
  saveWith,
  shownForSave,
  showsPriceAgain,
  type PriceShown,
} from "@/lib/new-order-price";
import { cn } from "@/lib/utils";
import {
  addCustomer,
  findCustomers,
  freeCounts,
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

export type NewOrderUnit = {
  id: string;
  name: string;
  productId: string;
  locationId: string;
};

type Failed = Extract<ActionResult, { ok: false }>;

const field = cn(inputClass, "w-full");

/**
 * New order's screen (§9.1 layout, §9.2 answers): header with the channel
 * as a read-only badge and one quiet line with the pickup place; the
 * customer; "Search to add products"; one block per line with its pickup
 * and return first and largest; the totals with VAT once and the deposit
 * apart; Hold, Save as draft, Reserve. The price is the server's
 * (priceDraft), asked again whenever the draft changes.
 */
export function NewOrderForm({
  slug,
  currency,
  locations,
  products,
  units,
  timeStepMinutes,
  holdMinutes,
  nowIso,
  mayChangePrice,
}: {
  slug: string;
  currency: string;
  locations: { id: string; name: string; timezone: string }[];
  products: NewOrderProduct[];
  units: NewOrderUnit[];
  timeStepMinutes: number;
  holdMinutes: number;
  nowIso: string;
  /**
   * The member may change a price (owners and managers; staff when the
   * shop allows it, staff_can_change_price): only then the price and
   * reason fields (§9.2 answer 8). The server and the database check again.
   */
  mayChangePrice: boolean;
}) {
  const t = useTranslations("NewOrderForm");
  const tP = useTranslations("OrderPage");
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
  const saveable = lines.length > 0 && shownForSave(price, key) !== null;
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

  const remove = (i: number) =>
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
        if (answer.ok) router.push(`/${slug}/orders/${answer.orderId}`);
        else {
          setFailed(answer);
          // The price changed since it was shown: priced again, and the
          // next Save (staff's) sends the new figures.
          if (answer.refusal.reason === "total_changed") setRound((n) => n + 1);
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
              onChange={(e) => setLocationId(e.target.value)}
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
              dates={lines[0] ?? fallback}
              onPick={addLine}
            />
            {lines.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">{t("noLines")}</p>
            ) : (
              <ol className="mt-3 flex flex-col">
                {lines.map((l, i) => {
                  const product = byId.get(l.productId);
                  const vehicle = product?.type === "vehicle";
                  const choices = units.filter(
                    (u) => u.productId === l.productId && u.locationId === locationId,
                  );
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
                              <>
                                <label htmlFor={`line-${i}-unit`} className="sr-only">
                                  {t("unit")}
                                </label>
                                <select
                                  id={`line-${i}-unit`}
                                  value={l.unitId ?? ""}
                                  onChange={(e) =>
                                    update(i, { unitId: e.target.value || null })
                                  }
                                  className="h-11 max-w-56 rounded-md border border-input bg-card px-2 sm:h-9"
                                >
                                  <option value="">{t("anyUnit")}</option>
                                  {choices.map((u) => (
                                    <option key={u.id} value={u.id}>
                                      {u.name}
                                    </option>
                                  ))}
                                </select>
                              </>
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
                          {l.price && amount && amount.listPrice !== amount.amount && (
                            <span className="sr-only">
                              {t("price.was", { amount: f.money(amount.listPrice) })}
                            </span>
                          )}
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
                      </div>
                      {mayChangePrice && (
                        <PriceChange
                          index={i}
                          currency={currency}
                          value={l.price ?? null}
                          onChange={(price) => update(i, { price })}
                        />
                      )}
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
          {shownPrice && !shownPrice.ok && current && !merged && (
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
          <div className="flex flex-col gap-2">
            <Button
              className="h-11"
              disabled={pending || !saveable || !customer}
              onClick={() => place("reserve")}
            >
              {t("reserve")}
            </Button>
            {!customer && lines.length > 0 && (
              <p className="text-xs text-muted-foreground">{tP("customer.noneHelp")}</p>
            )}
            <Button
              variant="outline"
              className="h-11"
              disabled={pending || !saveable}
              onClick={() => place("hold")}
            >
              {t("hold", { minutes: holdMinutes })}
            </Button>
            <Button
              variant="outline"
              className="h-11"
              disabled={pending || !saveable}
              onClick={() => place("draft")}
            >
              {t("draft")}
            </Button>
          </div>
        </aside>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ customer

/**
 * A staff price change on one line (§9.2 answer 8): the price the line
 * comes to instead, never above what it comes to now (the server answers
 * price_too_high), and why, if staff want to say (optional, Mark, 4 Dec
 * 2026; up to 500 characters: the database keeps it on the line with who
 * changed it, and History shows it). Shown only to members who may change
 * a price. An empty price is no price change.
 */
function PriceChange({
  index,
  currency,
  value,
  onChange,
}: {
  index: number;
  currency: string;
  value: { amount: number; reason: string } | null;
  onChange: (price: { amount: number; reason: string } | null) => void;
}) {
  const t = useTranslations("NewOrderForm.price");
  const [open, setOpen] = useState(value !== null);
  const [text, setText] = useState(value ? moneyInputValue(value.amount, currency) : "");
  const [reason, setReason] = useState(value?.reason ?? "");
  const send = (nextText: string, nextReason: string) => {
    const minor = nextText.trim() === "" ? null : parseMoney(nextText, currency);
    onChange(minor === null ? null : { amount: minor, reason: nextReason });
  };
  const invalid = text.trim() !== "" && parseMoney(text, currency) === null;
  if (!open)
    return (
      <Button
        type="button"
        variant="link"
        className="mt-1 h-11 px-0 sm:h-8"
        data-testid={`new-line-${index}-change-price`}
        onClick={() => setOpen(true)}
      >
        {t("change")}
      </Button>
    );
  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:items-end">
      <label className="flex flex-col gap-1 text-sm">
        {t("amount")}
        <input
          id={`line-${index}-price`}
          inputMode="decimal"
          className={field}
          value={text}
          aria-invalid={invalid}
          onChange={(e) => {
            setText(e.target.value);
            send(e.target.value, reason);
          }}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("reason")}
        <input
          id={`line-${index}-price-reason`}
          className={field}
          maxLength={500}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            send(text, e.target.value);
          }}
        />
      </label>
      <Button
        type="button"
        variant="ghost"
        className="h-11 sm:h-9"
        onClick={() => {
          setOpen(false);
          setText("");
          setReason("");
          onChange(null);
        }}
      >
        {t("undo")}
      </Button>
      {invalid && <p className="text-sm text-destructive sm:col-span-3">{t("invalid")}</p>}
    </div>
  );
}

function CustomerPicker({
  slug,
  customer,
  onChange,
}: {
  slug: string;
  customer: CustomerHit | null;
  onChange: (c: CustomerHit | null) => void;
}) {
  const t = useTranslations("NewOrderForm.customer");
  const tP = useTranslations("OrderPage.customer");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (query.trim().length < 2) return;
    let live = true;
    const id = setTimeout(() => {
      void answered(() => findCustomers(slug, query), []).then((rows) => live && setHits(rows));
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [slug, query]);

  // Quick add: who they may be already, with the choices.
  const tC = useTranslations("Customers");
  const existing = useExisting(slug, adding && !customer ? { full_name: name, phone, email } : null);
  const busy = pending || existing.checking;
  const [detailsRefusal, setDetailsRefusal] = useState<CustomerRefusal | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Whether the form is still open: a late answer never replaces a customer
  // picked in the meantime.
  const open = useRef(false);
  useEffect(() => {
    open.current = adding && !customer;
    return () => {
      open.current = false;
    };
  }, [adding, customer]);
  const use = (next: CustomerHit) => {
    if (!open.current) return;
    setAdding(false);
    onChange(next);
  };
  const saveNew = async (asNew = false) => {
    setError(null);
    setDetailsRefusal(null);
    if (!asNew) {
      const next = await existing.beforeSave();
      if (next === "failed") setError("check_failed");
      if (next !== "save") return;
    }
    start(async () => {
      const answer = await answered(() => addCustomer(slug, { name, phone, email }), NO_ANSWER);
      if (answer.ok) use(answer.customer);
      else setError(answer.refusal.reason);
    });
  };
  const addDetails = (row: ExistingCustomer, details: Partial<CustomerValues>) => {
    setError(null);
    setDetailsRefusal(null);
    start(async () => {
      const answer = await answered(
        () => addCustomerDetails(slug, { id: row.id, expectedUpdatedAt: row.updatedAt, details }),
        { ok: false, reason: "no_answer" } as CustomerRefusal,
      );
      if (answer.ok) use(answer.customer);
      else {
        setDetailsRefusal(answer);
        existing.again();
      }
    });
  };

  const shownHits = query.trim().length >= 2 ? hits : [];
  const customerKeys = searchKeys("customer-results");
  if (customer)
    return (
      <OrderCard
        title={tP("title")}
        action={
          <Button variant="link" className="h-11 px-0 sm:h-9" onClick={() => onChange(null)}>
            {t("change")}
          </Button>
        }
      >
        <p className="font-semibold break-words" data-testid="new-customer">
          {customer.name}
        </p>
        <p className="text-sm text-muted-foreground">
          {[customer.phone, customer.email].filter(Boolean).join(" · ")}
        </p>
        {/* A warning, read out when the customer is picked; it blocks nothing. */}
        {customer.doNotRent && (
          <div
            role="alert"
            data-testid="do-not-rent"
            className="mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
          >
            <p className="font-semibold text-destructive">{t("doNotRent")}</p>
            <p className="break-words whitespace-pre-line">{customer.reason}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("warnOnly")}</p>
          </div>
        )}
      </OrderCard>
    );

  return (
    <OrderCard title={tP("title")}>
      {!adding ? (
        <>
          <label htmlFor="customer-search" className="mb-1 block text-sm font-medium">
            {t("search")}
          </label>
          <input
            id="customer-search"
            type="search"
            className={field}
            autoComplete="off"
            value={query}
            placeholder={t("searchHelp")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={customerKeys.onInputKeyDown}
          />
          {shownHits.length > 0 && (
            <ul
              id="customer-results"
              className="mt-2 flex flex-col rounded-md border"
              onKeyDown={(e) =>
                customerKeys.onListKeyDown(
                  e,
                  document.getElementById("customer-search") as HTMLInputElement | null,
                )
              }
            >
              {shownHits.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="flex min-h-11 w-full flex-col items-start px-3 py-1.5 text-left text-sm hover:bg-muted"
                    onClick={() => onChange(c)}
                  >
                    <span className="flex flex-wrap items-center gap-1.5 font-medium">
                      {c.name}
                      {c.doNotRent && <Chip tone="bad">{t("doNotRent")}</Chip>}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {[c.phone, c.email].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button
            type="button"
            variant="link"
            className="mt-1 h-11 px-0 sm:h-8"
            onClick={() => {
              setAdding(true);
              setName(query);
            }}
          >
            {t("add")}
          </Button>
          <p className="text-xs text-muted-foreground">{tP("noneHelp")}</p>
        </>
      ) : (
        <form
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            void saveNew();
          }}
          className="flex flex-col gap-2"
        >
          {(
            [
              ["customer-name", t("name"), name, setName, "text"],
              ["customer-phone", t("phone"), phone, setPhone, "tel"],
              ["customer-email", t("email"), email, setEmail, "email"],
            ] as const
          ).map(([id, label, value, set, type]) => (
            <div key={id}>
              <label htmlFor={id} className="mb-1 block text-sm font-medium">
                {label}
              </label>
              <input
                id={id}
                type={type}
                className={field}
                value={value}
                required={id === "customer-name"}
                onChange={(e) => set(e.target.value)}
              />
            </div>
          ))}
          {error && (
            <FocusedAlert answer={error} className="scroll-mt-20 text-sm text-destructive">
              {error === "check_failed"
                ? tC("duplicates.tryAgain")
                : error === "no_answer"
                  ? tC("refusal.no_answer")
                  : t(error === "invalid_customer" ? "invalid" : "failed")}
            </FocusedAlert>
          )}
          <div className="flex gap-2">
            <Button type="submit" className="h-11 sm:h-9" disabled={busy}>
              {t("save")}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 sm:h-9"
              // Leaving would not stop a save on its way.
              disabled={pending}
              onClick={() => setAdding(false)}
            >
              {t("cancel")}
            </Button>
          </div>
          {/* Under the buttons, so Save never moves from under a finger. Read out
              when it appears. */}
          {detailsRefusal && (
            <CustomerRefusalMessage refusal={detailsRefusal} slug={slug} details />
          )}
          <div role="status">
            {existing.rows.length > 0 && (
              <ExistingCustomers
                rows={existing.rows}
                slug={slug}
                place="order"
                typed={{ full_name: name, phone, email }}
                pending={busy}
                settling={existing.settling}
                onUse={use}
                onAdd={addDetails}
                onNew={() => {
                  // The browser's own check: a name is needed.
                  if (form.current?.reportValidity()) void saveNew(true);
                }}
              />
            )}
          </div>
        </form>
      )}
    </OrderCard>
  );
}

// ------------------------------------------------------------ search to add

function ProductSearch({
  slug,
  products,
  locationId,
  dates,
  onPick,
}: {
  slug: string;
  products: NewOrderProduct[];
  locationId: string;
  dates: { pickupAt: string; returnAt: string };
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
            const count = free[p.id];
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
                  <span>{p.name}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {count === undefined
                      ? ""
                      : count === null
                        ? t("noCount")
                        : t("free", { count })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
