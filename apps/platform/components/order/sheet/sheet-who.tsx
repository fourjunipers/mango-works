"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { CustomerView, OrderView } from "@/lib/order-view";
import type { CustomerCardProfile } from "../customer-card";
import { useSheetFormat } from "./sheet-format";
import { Word } from "./sheet-bits";

/** Who it is for on the left, when on the right. New order puts its own fields in both. */
export function SheetWho({ customer, dates }: { customer: ReactNode; dates: ReactNode }) {
  return (
    <div className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
      {customer}
      {dates}
    </div>
  );
}

const Label = ({ children }: { children: ReactNode }) => (
  <span className="block text-xs text-muted-foreground">{children}</span>
);

function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * The customer: the name (it opens the profile), the phone, and one grey line.
 * "Do not rent" is a red word with its reason: a warning, nothing is blocked.
 */
export function WhoCustomer({
  customer,
  profile = null,
  onAdd,
}: {
  customer: CustomerView | null;
  profile?: CustomerCardProfile | null;
  /** Given while the order has nobody and can get one. */
  onAdd?: () => void;
}) {
  const t = useTranslations("OrderPage.customer");
  const tAdd = useTranslations("AddCustomer");
  const locale = useLocale();
  // Takes the focus once a customer was added: the word is gone then.
  if (!customer)
    return (
      <div id="order-customer" tabIndex={-1} className="scroll-mt-20 outline-none">
        <Label>{t("title")}</Label>
        <p className="text-sm">{t("none")}</p>
        {onAdd && (
          <Word data-testid="add-customer" onClick={onAdd}>
            {tAdd("open")}
          </Word>
        )}
      </div>
    );
  const more = [
    customer.email,
    customer.countryCode && countryName(customer.countryCode, locale),
    t("earlierOrders", { count: customer.earlierOrders }),
    customer.depositWaived && t("depositWaived"),
  ].filter(Boolean);
  return (
    <div id="order-customer" tabIndex={-1} className="min-w-0 scroll-mt-20 outline-none">
      <Label>{t("title")}</Label>
      <p className="flex flex-wrap items-center gap-x-3 break-words">
        {profile ? (
          <Link
            href={profile.href}
            className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4 lg:min-h-0"
          >
            {customer.name}
          </Link>
        ) : (
          <span className="font-semibold">{customer.name}</span>
        )}
        {customer.phone && (
          <a
            href={`tel:${customer.phone.replace(/[^\d+]/g, "")}`}
            className="inline-flex min-h-11 items-center text-sm lg:min-h-0"
          >
            {customer.phone}
          </a>
        )}
      </p>
      {profile?.doNotRent && (
        <p data-testid="do-not-rent" className="text-sm break-words text-destructive">
          <b className="font-semibold">{t("doNotRent")}</b> {profile.reason}
        </p>
      )}
      {profile?.doNotRent === null && (
        <p data-testid="do-not-rent-unread" className="text-sm text-destructive">
          {t("flagUnread")}
        </p>
      )}
      {/* On a phone these are behind the name, on the profile it opens. */}
      <p className={profile ? "text-sm break-words text-muted-foreground max-lg:hidden" : "text-sm break-words text-muted-foreground"}>
        {more.join(" · ")}
      </p>
      {customer.note && <p className="text-sm break-words">{customer.note}</p>}
    </div>
  );
}

/**
 * Pickup and return. Before pickup four small fields that open Change dates;
 * once a bike is out plain text with the word Extend. With several bikes the
 * words are on each line, and here are the first pickup and the last return.
 */
export function WhoDates({
  order,
  change,
  extend,
}: {
  order: OrderView;
  change?: () => void;
  extend?: () => void;
}) {
  const t = useTranslations("OrderPage");
  const tSheet = useTranslations("OrderSheet");
  const f = useSheetFormat(order.currency, order.timeZone);
  const live = order.rentals.filter((r) => r.stage !== "canceled");
  const several = live.length > 1;
  const same = live.length > 0 && live.every((r) => r.pickupAt === order.firstPickupAt && r.returnAt === order.lastReturnAt);
  const days = same ? live[0].days : order.rentals.length === 1 ? order.rentals[0].days : null;
  const sides = [
    { key: "pickup", label: t(several ? "header.firstPickup" : "header.pickup"), at: order.firstPickupAt },
    { key: "return", label: t(several ? "header.lastReturn" : "header.return"), at: order.lastReturnAt },
  ];
  const field = "inline-flex h-11 items-center rounded-md border border-input px-2.5 lg:h-9";
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {sides.map((s) =>
          change ? (
            <button
              key={s.key}
              type="button"
              data-testid={`sheet-${s.key}`}
              aria-haspopup="dialog"
              aria-label={`${s.label} ${f.when(s.at)}. ${t("rentalAction.change_dates")}`}
              onClick={change}
              className="rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Label>{s.label}</Label>
              <span className="mt-0.5 flex gap-1 text-sm whitespace-nowrap tabular-nums">
                <span className={field}>{f.date(s.at)}</span>
                <span className={field}>{f.time(s.at)}</span>
              </span>
            </button>
          ) : (
            <div key={s.key} data-testid={`sheet-${s.key}`}>
              <Label>{s.label}</Label>
              <span className="text-sm font-medium whitespace-nowrap tabular-nums">{f.when(s.at)}</span>
            </div>
          ),
        )}
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
        {days !== null && t("lines.days", { count: days })}
        {extend && (
          <Word data-testid="sheet-extend" onClick={extend}>
            {tSheet("extend")}
          </Word>
        )}
      </p>
    </div>
  );
}
