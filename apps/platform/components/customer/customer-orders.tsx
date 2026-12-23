"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { moreCustomerOrders } from "@/app/[tenant]/customers/actions";
import { OrderRow } from "@/components/order/order-row";
import { Button } from "@/components/ui/button";
import {
  appendRows,
  type CustomerOrdersPage,
  type CustomerRefusal,
} from "@/lib/customers";
import { answered } from "@/lib/no-answer";

/** The customer's orders, newest first, 50 at a time (customer_orders()). */
export function CustomerOrders({
  slug,
  customerId,
  first,
  nowIso,
  timeZone,
}: {
  slug: string;
  customerId: string;
  first: CustomerOrdersPage;
  nowIso: string;
  timeZone: string;
}) {
  const t = useTranslations("Customers");
  const [more, setMore] = useState<CustomerOrdersPage | null>(null);
  const [failed, setFailed] = useState<CustomerRefusal | null>(null);
  const [pending, start] = useTransition();
  const rows = more ? appendRows(first.rows, more.rows) : first.rows;
  const next = more ? more.next : first.next;
  const now = new Date(nowIso);
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">{t("profile.noOrders")}</p>;
  return (
    <>
      <ul className="-mx-3 divide-y border-y sm:-mx-4" data-testid="customer-orders">
        {rows.map((row) => (
          <OrderRow
            key={row.id}
            row={row}
            slug={slug}
            now={now}
            timeZone={timeZone}
            showCustomer={false}
          />
        ))}
      </ul>
      {failed && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {t(failed.reason === "no_answer" ? "readRefusal.no_answer" : "profile.ordersFailed")}
        </p>
      )}
      {next && (
        <Button
          type="button"
          variant="outline"
          className="mt-3 h-11"
          disabled={pending}
          onClick={() => {
            setFailed(null);
            start(async () => {
              const answer = await answered(
                () => moreCustomerOrders(slug, customerId, next),
                { ok: false, reason: "no_answer" } as CustomerRefusal,
              );
              if (answer.ok)
                setMore({
                  ok: true,
                  rows: appendRows(more?.rows ?? [], answer.rows),
                  next: answer.next,
                });
              else setFailed(answer);
            });
          }}
        >
          {t(pending ? "list.loading" : "list.more")}
        </Button>
      )}
    </>
  );
}
