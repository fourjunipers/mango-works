"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { addCustomerDetails } from "@/app/[tenant]/customers/actions";
import {
  addCustomer,
  findCustomers,
  type CustomerHit,
} from "@/app/[tenant]/new-order/actions";
import { ExistingCustomers } from "@/components/customer/duplicates";
import { CustomerRefusalMessage } from "@/components/customer/refusal";
import { useExisting } from "@/components/customer/use-existing";
import { FocusedAlert } from "@/components/focused-alert";
import { inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { CustomerRefusal, CustomerValues, ExistingCustomer } from "@/lib/customers";
import { searchKeys } from "@/lib/list-keys";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import { Chip, OrderCard } from "./bits";
import { NewCustomerPhotos } from "./new-customer-photos";

const field = cn(inputClass, "w-full");

/**
 * Choose a customer: search, or type a new one (who they may be already is
 * shown first). New order and "Add customer" on the order page use it; the
 * customer is only picked here, never put on an order.
 */
export function CustomerPicker({
  slug,
  customer,
  onChange,
  help,
  focusFields = false,
}: {
  slug: string;
  customer: CustomerHit | null;
  onChange: (c: CustomerHit | null) => void;
  /** Why a customer is asked for; New order's own words when left out. */
  help?: string;
  /** "Add a new customer" puts the cursor in the first empty field: one click less. */
  focusFields?: boolean;
}) {
  const t = useTranslations("NewOrderForm.customer");
  const tP = useTranslations("OrderPage.customer");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const [adding, setAdding] = useState(false);
  /** The customer this form added: their documents can be photographed at once. */
  const [addedId, setAddedId] = useState<string | null>(null);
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
      if (answer.ok) {
        if (open.current) setAddedId(answer.customer.id);
        use(answer.customer);
      } else setError(answer.refusal.reason);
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
        {customer.id === addedId && <NewCustomerPhotos key={addedId} slug={slug} customerId={addedId} />}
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
          <p className="text-xs text-muted-foreground">{help ?? tP("noneHelp")}</p>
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
                // The name is there already when it was typed in the search.
                autoFocus={focusFields && id === (name ? "customer-phone" : "customer-name")}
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
