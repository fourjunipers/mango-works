/** The bike list as staff see it (one-order-page.md, section 20.2): seven bikes, seven rows. */
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { bikeRows, type Bike } from "@/lib/bike-list";
import { reservedOrder } from "@/lib/order-view-fixtures";
import type { RentalView } from "@/lib/order-view";
import { BikeList, KeptWords } from "./bike-list";
import { OrderLines } from "./order-lines";

const render = (node: ReactNode, locale: "en" | "th" = "en") =>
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
  );
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ,/g, ",").trim();

const taken = (unitId: string, name: string, kept: Bike["kept"]): Bike => ({
  unitId, name, current: false, free: false, kept,
});
const fleet: Bike[] = [
  { unitId: "u1", name: "1AB-123", current: true, free: true, kept: null },
  { unitId: "u2", name: "2CD-456", current: false, free: true, kept: null },
  taken("u3", "3EF-789", { what: "order", orderId: "o38", number: 1038, until: "2026-12-24T03:00:00Z" }),
  taken("u4", "4GH-012", { what: "workshop", until: "2026-12-27T03:00:00Z" }),
  taken("u5", "5IJ-111", { what: "late", orderId: "o31", number: 1031, due: "2026-12-19T03:00:00Z" }),
  taken("u7", "7MN-333", { what: "workshop", until: null }),
  taken("u8", "8PQ-444", { what: "this_order" }),
];
const list = (over: Partial<ComponentProps<typeof BikeList>> = {}, locale: "en" | "th" = "en") =>
  render(
    <BikeList
      rows={bikeRows(fleet)}
      timeZone="Asia/Bangkok"
      orderHref={(id) => `/bsr/orders/${id}`}
      onPick={() => {}}
      {...over}
    />,
    locale,
  );
const rowsOf = (html: string) =>
  [...html.matchAll(/<li[^>]*data-testid="bike-row"[\s\S]*?<\/li>/g)].map((m) => m[0]);

describe("one row a bike", () => {
  it("the plate and one reason; the order's number is a link; late in red", () => {
    const rows = rowsOf(list());
    expect(rows.map(text)).toEqual([
      "1AB-123 on this order",
      "2CD-456 free",
      "3EF-789 on #1038 until Dec 24, 10:00",
      "4GH-012 in the workshop until Dec 27",
      "5IJ-111 out on #1031, due back Dec 19 late",
      "7MN-333 in the workshop",
      "8PQ-444 on this order already",
    ]);
    expect(rows[2]).toContain('href="/bsr/orders/o38"');
    expect(rows[4]).toContain('href="/bsr/orders/o31"');
    expect(rows[4]).toMatch(/text-destructive[^>]*>late</);
  });
  it("only a free bike is a button, a finger high; the order's own has the tick", () => {
    const rows = rowsOf(list());
    expect(rows.map((r) => r.includes("<button"))).toEqual([true, true, false, false, false, false, false]);
    for (const r of rows) expect(r).toContain("min-h-11");
    expect(rows.map((r) => r.includes('data-testid="bike-tick"'))).toEqual([true, ...Array(6).fill(false)]);
    expect(rows[0]).toContain('aria-pressed="true"');
  });
  it("the order's own bike in the workshop: said on its row", () => {
    expect(text(rowsOf(list({ inWorkshop: true }))[0])).toBe("1AB-123 on this order · in the workshop");
  });
  it("New order: an order's link opens beside the form, never over what was typed", () => {
    const html = rowsOf(list({ newTab: true, form: true }))[2];
    expect(html).toContain('target="_blank"');
    expect(html).toContain("opens in a new tab");
  });
  it("in Thai too", () => {
    for (const r of rowsOf(list({}, "th"))) expect(text(r)).toMatch(/[ก-๙]/);
  });
});

describe("above the rows", () => {
  it("the search is there for two bikes as for many", () => {
    expect(list({ rows: bikeRows(fleet.slice(0, 2)) })).toContain('type="search"');
    expect(list()).toContain('type="search"');
  });
  it("the best free one: only where asked for", () => {
    expect(list()).not.toContain("The best free one");
    expect(text(list({ first: { label: "The best free one", ticked: false } }))).toContain("The best free one");
  });
  it("lost or sold: one line on top", () => {
    expect(text(list({ gone: "1AB-123" }))).toContain("1AB-123 is no longer in the fleet. Choose another.");
  });
  it("none free, no bike at all, and still loading", () => {
    expect(text(list({ rows: bikeRows(fleet.slice(2)) }))).toContain("None is free for these dates.");
    expect(text(list({ rows: [] }))).toContain("There is no bike of this model at this place.");
    expect(text(list({ rows: null }))).toContain("Loading the bikes");
  });
});

describe("the reason alone, under a plate chosen on New order", () => {
  it("another line of the form", () => {
    expect(
      text(render(<KeptWords kept={{ what: "other_line" }} timeZone="Asia/Bangkok" orderHref={() => ""} />)),
    ).toBe("on another line of this order");
  });
});

describe("the order's line", () => {
  const lineOf = (over: Partial<RentalView>) =>
    render(
      <OrderLines
        onRentalAction={() => {}}
        order={{
          ...reservedOrder,
          rentals: [
            { ...reservedOrder.rentals[0], actions: [{ action: "pick_up" }, { action: "assign_unit" }], ...over },
          ],
        }}
      />,
    );
  it("the plate is what is pressed; no 'Change bike' among the buttons", () => {
    const html = lineOf({ plate: "1AB-123" });
    expect(html).toMatch(/<button[^>]*aria-label="1AB-123, change bike"/);
    expect(text(html)).not.toMatch(/Change bike|Assign a bike/);
  });
  it("no bike yet: Assign a bike", () => {
    const html = lineOf({ plate: null, unitId: null, shortage: true });
    expect(text(html)).toContain("Assign a bike");
    expect(text(html)).not.toContain("No vehicle assigned yet");
  });
  it("a plate that can't be changed is no button", () => {
    const html = lineOf({ plate: "1AB-123", actions: [{ action: "return" }] });
    expect(html).not.toContain("change bike");
    expect(text(html)).toContain("1AB-123");
  });
});
