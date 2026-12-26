/**
 * The people an order's screens name. A person with no name is "No name
 * yet", never left out and never "the system"; only something no person did
 * is the system's.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import {
  FIXTURE_NOW,
  canceledOrder,
  motoMangosOrder,
  reservedOrder,
  returnedOrder,
} from "@/lib/order-view-fixtures";
import { takeSumOf } from "@/lib/take-money";
import { HistoryCard } from "./history-card";
import { OrderPageView } from "./order-page-view";
import { PaymentsCard } from "./payments-card";

const text = (node: ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("History", () => {
  const who = (
    event: string,
    detail: Record<string, unknown> = {},
    by: string | null = null,
    locale: "en" | "th" = "en",
  ) =>
    text(
      <HistoryCard
        events={[{ at: "2026-12-04T03:00:00Z", event, by, detail }]}
        currency="THB"
        timeZone="UTC"
      />,
      locale,
    );

  it.each<[string, Record<string, unknown>]>([
    ["pick_up", {}],
    ["return", {}],
    ["save", {}],
    ["unarchive", {}],
    ["price_changed", {}],
    ["reserve", { channel: "walk_in" }],
    ["draft", { channel: "phone" }],
    ["cancel", { cancelled_by: "shop" }],
    ["payment", { source: "staff" }],
    ["deposit_in", { source: "staff" }],
  ])("%s %j by a person with no name: No name yet", (event, detail) => {
    expect(who(event, detail)).toContain("by No name yet");
    expect(who(event, detail)).not.toContain("by the system");
  });

  it.each<[string, Record<string, unknown>]>([
    ["hold_expired", {}],
    ["expire", {}],
    // The nightly job's archive and one by hand look the same in the read.
    ["archive", {}],
    ["reserve", { channel: "marketplace" }],
    ["cancel", { cancelled_by: "system" }],
    ["payment", { source: "provider" }],
    ["credit_write_off", { source: "system" }],
    ["something_new", {}],
  ])("%s %j with no person: the system", (event, detail) => {
    expect(who(event, detail)).toContain("by the system");
  });

  it("a named person is named, whatever the event", () => {
    expect(who("archive", {}, "Nok")).toContain("by Nok");
    expect(who("save", {}, "Nok")).toContain("by Nok");
  });

  it("in Thai", () => {
    expect(who("save", {}, null, "th")).toContain("โดย ยังไม่มีชื่อ");
  });
});

// "" is a person with no name; null is no person (lib/member-name.ts).
describe("the header, the cancellation and the payments", () => {
  const page = (order: typeof reservedOrder) =>
    text(<OrderPageView order={order} now={FIXTURE_NOW} />);

  it("the header: made by No name yet, not booked online", () => {
    const t = page({ ...reservedOrder, createdBy: "" });
    expect(t).toContain("by No name yet");
    expect(t).not.toContain("Booked online");
    expect(page(motoMangosOrder)).toContain("Booked online");
  });

  it("the cancellation: recorded by No name yet; nothing when no person did it", () => {
    const cancel = canceledOrder.cancel!;
    expect(
      page({ ...canceledOrder, cancel: { ...cancel, recordedBy: "" } }),
    ).toContain("Recorded by No name yet.");
    expect(
      page({ ...canceledOrder, cancel: { ...cancel, recordedBy: null } }),
    ).not.toContain("Recorded by");
  });

  // Who took a payment is in History, not on its row (Mark, 25 Dec 2026).
  it("a payment's row names nobody", () => {
    const card = (recordedBy: string | null) => {
      const [entry] = returnedOrder.payments.entries;
      return text(
        <PaymentsCard
          sum={takeSumOf(returnedOrder, FIXTURE_NOW)}
          payments={{
            ...returnedOrder.payments,
            entries: [{ ...entry, recordedBy }],
          }}
          currency={returnedOrder.currency}
          timeZone={returnedOrder.timeZone}
        />,
      );
    };
    expect(card("")).not.toContain("No name yet");
    expect(card("Nok")).not.toContain("Nok");
  });
});
