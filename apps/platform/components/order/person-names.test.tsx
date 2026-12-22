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

describe("History: someone no longer in the team", () => {
  type Events = React.ComponentProps<typeof HistoryCard>["events"];
  const at = "2026-12-04T03:00:00Z";
  const made = (channel: string): Events[number] => ({
    at,
    event: "reserve",
    by: "Ploy",
    detail: { channel },
  });
  const left = "by Someone no longer in the team";
  /** The last event's words, on an order made through the channel. */
  const who = (
    event: string,
    by: string | null,
    {
      detail = {},
      channel = "walk_in",
      team = { names: ["Ploy", "Som"], nameless: false },
      locale = "en",
    }: {
      detail?: Record<string, unknown>;
      channel?: string;
      team?: React.ComponentProps<typeof HistoryCard>["team"];
      locale?: "en" | "th";
    } = {},
  ) => {
    const all = text(
      <HistoryCard
        events={[made(channel), { at, event, by, detail }]}
        team={team}
        currency="THB"
        timeZone="UTC"
      />,
      locale,
    );
    // Newest first: what comes before the order's own first event.
    return all.slice(0, all.lastIndexOf(locale === "en" ? "by " : "โดย "));
  };

  it("a name nobody in the team has", () => {
    expect(who("pick_up", "Nok")).toContain(left);
    expect(who("pick_up", "Nok")).not.toContain("Nok");
    expect(who("archive", "Nok")).toContain(left);
    expect(who("payment", "Nok", { detail: { source: "staff" } })).toContain(left);
    expect(who("pick_up", "Nok", { locale: "th" })).toContain(
      "โดย ผู้ที่ไม่ได้อยู่ในทีมแล้ว",
    );
  });

  it("a name someone in the team has is shown", () => {
    expect(who("pick_up", "Som")).toContain("by Som ");
  });

  it("no name: they left when everyone in the team has one, else No name yet", () => {
    expect(who("pick_up", null)).toContain(left);
    const nameless = { names: ["Ploy"], nameless: true };
    expect(who("pick_up", null, { team: nameless })).toContain("by No name yet");
  });

  it("the system stays the system", () => {
    for (const event of ["hold_expired", "expire", "archive"])
      expect(who(event, null)).toContain("by the system");
    expect(who("cancel", null, { detail: { cancelled_by: "system" } })).toContain(
      "by the system",
    );
  });

  it("the team could not be read: as the read names them", () => {
    expect(who("pick_up", "Nok", { team: null })).toContain("by Nok");
    expect(who("pick_up", null, { team: null })).toContain("by No name yet");
  });

  it("an order made online: its names may be a customer's, so they are left as they are", () => {
    expect(who("confirm", "Nok", { channel: "marketplace" })).toContain("by Nok");
    expect(who("confirm", null, { channel: "booking_page" })).toContain(
      "by No name yet",
    );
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

  it("a payment: No name yet; nothing when no person took it", () => {
    const card = (recordedBy: string | null) => {
      const [entry] = returnedOrder.payments.entries;
      return text(
        <PaymentsCard
          payments={{
            ...returnedOrder.payments,
            entries: [{ ...entry, recordedBy }],
          }}
          currency={returnedOrder.currency}
          timeZone={returnedOrder.timeZone}
        />,
      );
    };
    expect(card("")).toContain("No name yet");
    expect(card(null)).not.toContain("No name yet");
  });
});
