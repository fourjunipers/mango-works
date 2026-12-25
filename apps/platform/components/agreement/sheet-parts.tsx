import type { ReactNode } from "react";
import type { Language } from "@/lib/agreement/form";
import type { OfferBike, OfferOrder, OfferOther } from "@/lib/agreement/offer";
import { inDateOrder } from "@/lib/agreement/line-order";
import { amount, lineName, moment } from "@/lib/agreement/show";
import { fill, words } from "@/lib/agreement/words/v2";

/**
 * The parts of the agreement that nobody types in: the page a customer reads
 * and signs, and the signed page shown to the staff later, draw them from
 * here. Every word is the drawing version's own (lib/agreement/words), every
 * figure the offer's, in the language of the terms. No link, no hook.
 */
export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-xl border bg-card p-4 sm:p-6">
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** A label over its value. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere whitespace-pre-line">{children}</dd>
    </div>
  );
}

/** The shop, as it is on the day; what is missing is left out, with no empty label. */
export function SheetHead({ order, language }: { order: OfferOrder; language: Language }) {
  const w = words[language];
  const { name, legal_name, address, place } = order.shop;
  return (
    <header className="px-1">
      <p className="text-xl font-semibold wrap-anywhere">{name}</p>
      {[legal_name, place, address].map(
        (line, i) =>
          line && (
            <p key={i} className="text-sm wrap-anywhere whitespace-pre-line text-muted-foreground">
              {line}
            </p>
          ),
      )}
      <h1 className="mt-4 text-2xl font-semibold">{w.title}</h1>
      <p>{fill(w.order, { number: order.number })}</p>
    </header>
  );
}

function Dates({ rented, zone, language }: { rented: OfferBike | OfferOther; zone: string; language: Language }) {
  const w = words[language];
  return (
    <>
      <Fact label={w.pickup}>{moment(rented.starts_at, zone, language)}</Fact>
      <Fact label={w.return}>{moment(rented.ends_at, zone, language)}</Fact>
      {rented.place && <Fact label={w.place}>{rented.place}</Fact>}
    </>
  );
}

/** The bikes, the things without a plate below them, and every line of the money. */
export function RentalPart({
  order,
  language,
  children,
}: {
  order: OfferOrder;
  language: Language;
  children?: ReactNode;
}) {
  const w = words[language];
  const money = (minor: number) => amount(minor, order, language);
  return (
    <Part title={w.rental}>
      <ul className="space-y-3">
        {order.bikes.map((bike) => (
          <li key={bike.rental_id} data-testid="agreement-bike" className="rounded-lg border p-3">
            <p className="font-semibold wrap-anywhere">{bike.name}</p>
            <dl className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {bike.units.map((unit, i) =>
                unit.plate ? (
                  <Fact key={i} label={w.plate}>
                    {unit.plate}
                  </Fact>
                ) : unit.frame_number ? (
                  <Fact key={i} label={w.frame}>
                    {unit.frame_number}
                  </Fact>
                ) : null,
              )}
              <Dates rented={bike} zone={order.time_zone} language={language} />
            </dl>
          </li>
        ))}
      </ul>
      {order.others.length > 0 && (
        <section aria-label={w.also} data-testid="agreement-others" className="mt-5">
          <h3 className="font-semibold">{w.also}</h3>
          <ul className="mt-2 space-y-3">
            {order.others.map((other) => (
              <li key={other.rental_id} className="rounded-lg border p-3">
                <p className="wrap-anywhere">{fill(w.quantity, { count: other.quantity, name: other.name })}</p>
                <dl className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
                  <Dates rented={other} zone={order.time_zone} language={language} />
                </dl>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label={w.price} data-testid="agreement-price" className="mt-5">
        <h3 className="font-semibold">{w.price}</h3>
        <ul className="mt-2 divide-y">
          {inDateOrder(order.lines).map((line, i) => (
            <li key={i} className="flex justify-between gap-4 py-2">
              <span className="min-w-0">
                <span className="block wrap-anywhere">{lineName(line, language)}</span>
                {line.from && line.to && (
                  <span className="block text-sm text-muted-foreground">
                    {moment(line.from, order.time_zone, language)} – {moment(line.to, order.time_zone, language)}
                  </span>
                )}
              </span>
              <span className="shrink-0 tabular-nums">{money(line.amount)}</span>
            </li>
          ))}
          {order.vat_on_top !== 0 && (
            <li className="flex justify-between gap-4 py-2">
              <span>{w.vat}</span>
              <span className="tabular-nums">{money(order.vat_on_top)}</span>
            </li>
          )}
        </ul>
        <Totals order={order} language={language} />
      </section>
      {children}
    </Part>
  );
}

export function Totals({ order, language }: { order: OfferOrder; language: Language }) {
  const w = words[language];
  return (
    <dl className="border-t pt-2">
      <div className="flex justify-between gap-4 py-1 font-semibold">
        <dt>{w.total}</dt>
        <dd className="tabular-nums">{amount(order.total, order, language)}</dd>
      </div>
      <div className="flex justify-between gap-4 py-1">
        <dt>{w.deposit}</dt>
        <dd className="tabular-nums">{amount(order.deposit, order, language)}</dd>
      </div>
    </dl>
  );
}
