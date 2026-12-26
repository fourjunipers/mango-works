/** The new order page's parts (one-order-page.md, J3), rendered to HTML. Invented orders. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import th from "../../../messages/th.json";
import { sheetFormat } from "./sheet-format";
import { OrderCard } from "../bits";
import { OrderSheetView, SheetFrame, type SheetHandlers } from "./order-sheet-view";
import { SheetBar, useBarWords } from "./sheet-bar";
import { SheetHead } from "./sheet-head";
import { monthList } from "./sheet-lines";
import { sheetSamples, type SampleName } from "./sheet-samples";
import { sheetMenu, unsavedSheet, type SheetInput } from "@/lib/order-sheet";

type Locale = "en" | "th";
const render = (node: ReactNode, locale: Locale = "en") =>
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
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const nothing = () => {};
const all: SheetHandlers = {
  onMain: nothing, onMenu: nothing, onRentalAction: nothing, onAddCustomer: nothing, onTakePayment: nothing,
  onRefund: nothing, onKeep: nothing, onGiveBack: nothing, onEditDeposit: nothing, onRemoveCharge: nothing,
  onKeepFromDeposit: nothing,
};
const removal = { onRemove: nothing, leaving: null, pending: false };
type Extra = Partial<Omit<Parameters<typeof OrderSheetView>[0], "input">>;
const view = (input: SheetInput, extra: Extra = {}, locale: Locale = "en") =>
  render(<OrderSheetView input={input} handlers={all} holdEnds="10:40" removal={removal} {...extra} />, locale);
const sheet = (name: SampleName, extra: Extra = {}, locale: Locale = "en") => view(sheetSamples[name], extra, locale);

/** The part with this test id, to its own closing tag. */
function part(html: string, id: string): string {
  const start = html.search(new RegExp(`<[a-z0-9]+[^>]*data-testid="${id}"`));
  if (start < 0) return "";
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))![1];
  let depth = 0;
  const tags = new RegExp(`<(/?)${tag}(?=[\\s>])[^>]*>`, "g");
  tags.lastIndex = start;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, tags.lastIndex);
  }
  return html.slice(start);
}
const said = (html: string, id: string) => text(part(html, id));

describe("the button and the state, one of each on the page", () => {
  const rows: [SampleName, string, string | null][] = [
    ["draft", "Draft", "Reserve"],
    ["held", "Held", "Reserve"],
    ["reserved", "Reserved", "Pick up, ฿2,750 not paid"],
    ["reserved_later", "Reserved", "Pick up, ฿4,750 not paid"],
    ["reserved_soon", "Reserved", "Pick up, ฿4,750 not paid"],
    ["reserved_several", "Reserved", "Pick up Honda Click 125i, ฿11,150 not paid"],
    ["reserved_paid", "Reserved", "Pick up"],
    ["out", "Picked up", "Return"],
    ["out_due_back", "Picked up", "Return"],
    ["out_monthly", "Picked up", "Take payment"],
    ["out_months_paid", "Picked up", "Return"],
    ["out_dearer_bike", "Picked up", "Take payment"],
    ["mixed", "1 out, 1 reserved", "Take payment"],
    ["returned_deposit", "Returned", "Keep ฿500 from the deposit"],
    ["returned_done", "Returned", null],
    ["returned_paid_too_much", "Returned", "Refund ฿250"],
    ["canceled_paid", "Canceled", "Refund ฿750"],
    ["canceled_done", "Canceled", null],
    ["archived", "Archived", null],
  ];
  it("every sample is in the table", () => {
    expect(rows.map(([name]) => name).sort()).toEqual(Object.keys(sheetSamples).sort());
  });
  it.each(rows)("%s: %s, %s", (name, state, button) => {
    const html = sheet(name);
    expect(said(html, "order-status")).toBe(state);
    expect(html.match(/data-testid="order-status"/g)).toHaveLength(1);
    expect(said(html, "main-action")).toBe(button ?? "");
    expect(html.match(/data-testid="main-action"/g) ?? []).toHaveLength(button ? 1 : 0);
  });
  it.each(Object.keys(sheetSamples) as SampleName[])("%s in Thai: every word is there", (name) => {
    expect(text(sheet(name, {}, "th")).length).toBeGreaterThan(50);
  });
  it("on a phone the bar says To pay beside the button, but no amount twice", () => {
    expect(said(sheet("out_monthly"), "sheet-bar")).toBe("To pay ฿6,000 Take payment");
    expect(said(sheet("reserved"), "sheet-bar")).toBe("Pick up, ฿2,750 not paid");
    expect(said(sheet("returned_deposit"), "sheet-bar")).toBe("Keep ฿500 from the deposit");
    expect(part(sheet("reserved"), "sheet-bar")).toContain("max-lg:fixed");
  });
  it("the bar stands above the tab bar, or at the edge when that is on top", () => {
    expect(part(sheet("reserved"), "sheet-bar")).toContain("max-lg:bottom-[calc(3.5rem");
    expect(part(sheet("reserved", { tabBar: "top" }), "sheet-bar")).toContain("max-lg:bottom-0");
  });
  it("a call on its way: the button waits", () => {
    expect(part(sheet("reserved", { pending: true }), "main-action")).toMatch(/disabled/);
  });
});

describe("the words of the dots", () => {
  const words = (name: SampleName, locale: Locale = "en") => {
    let out: string[] = [];
    function Say() {
      const w = useBarWords(sheetFormat(locale, "THB", "Asia/Bangkok"), "10:40");
      out = sheetMenu(sheetSamples[name]).map(w.item);
      return null;
    }
    render(<Say />, locale);
    return out;
  };
  it.each([
    ["draft", ["Hold until 10:40", "Add a discount", "Cancel order"]],
    ["held", ["Add a discount", "Cancel order"]],
    ["reserved", ["Back to draft", "Cancel order"]],
    ["reserved_paid", ["Back to draft", "Refund", "Cancel order"]],
    ["out", ["Return early", "Undo pickup", "Take payment", "Refund"]],
    ["out_due_back", ["Undo pickup", "Take payment", "Refund"]],
    ["out_monthly", ["Return", "Return early", "Undo pickup", "Refund"]],
    ["mixed", ["Undo pickup", "Refund"]],
    ["returned_deposit", ["Undo return", "Refund"]],
    ["returned_done", ["Undo return", "Archive", "Refund"]],
    ["canceled_paid", ["Restore as draft"]],
    ["archived", ["Unarchive"]],
  ] as [SampleName, string[]][])("%s", (name, expected) => {
    expect(words(name)).toEqual(expected);
    expect(words(name, "th").every((w) => w.length > 0)).toBe(true);
  });
});

describe("the sum", () => {
  it("reserved: Rental and Deposit add up to To pay", () => {
    const html = sheet("reserved");
    expect(said(html, "sum-rental")).toContain("Rental ฿750");
    expect(said(html, "deposit-word")).toBe("Not yet received");
    expect(said(html, "deposit-to-pay")).toBe("฿2,000");
    expect(said(html, "sheet-total")).toBe("฿2,750");
    expect(said(html, "sheet-take-payment")).toBe("Take payment");
  });
  it("paid: grey, with the word", () => {
    const html = sheet("reserved_paid");
    expect(said(html, "sum-rental")).toContain("Rental Paid ฿750");
    expect(part(html, "sum-rental")).toContain('data-open="false"');
    expect(said(html, "sheet-total")).toBe("฿0");
    expect(html).not.toContain("sheet-take-payment");
  });
  it("monthly: the month, since when, the next one and the hold that was let go", () => {
    const html = sheet("out_monthly");
    expect(said(html, "sum-rental")).toContain("Rental Month 3 ฿6,000 ฿12,000 paid · ฿6,000 not yet Due since Dec 12");
    expect(said(html, "sum-vat")).toContain("In all ฿24,000 · VAT 7%");
    expect(said(html, "sum-later")).toBe("Due later next Jan 12 ฿6,000");
    expect(said(html, "deposit-word")).toBe("Hold released");
    expect(said(html, "months-paid")).toBe("Months 1–2 · Paid ฿12,000");
    expect(said(html, "months-later")).toBe("Month 4 · Due later ฿6,000");
  });
  it("for a later day, nothing paid: due at the pickup, never Paid", () => {
    const html = sheet("reserved_later");
    expect(said(html, "sum-rental")).toBe("Rental Due Dec 27 ฿2,750");
    expect(part(html, "sum-rental")).toContain('data-open="false"');
    expect(said(html, "sheet-total")).toBe("฿2,000");
    expect(html).not.toContain("sum-later");
    expect(said(html, "sheet-take-payment")).toBe("Take payment");
  });
  it("an hour before: all of it is to pay", () => {
    expect(said(sheet("reserved_soon"), "sum-rental")).toBe("Rental ฿2,750");
    expect(said(sheet("reserved_soon"), "sheet-total")).toBe("฿4,750");
  });
  it("months paid, one ahead: what was paid, and the next with its day", () => {
    const html = sheet("out_months_paid");
    expect(said(html, "sum-rental")).toBe("Rental ฿6,000 ฿24,000 paid · ฿6,000 on Jan 15");
    expect(said(html, "sheet-total")).toBe("฿0");
  });
  it("a bike for tomorrow is due later, today's is paid", () => {
    const html = sheet("mixed");
    expect(said(html, "sum-rental")).toBe("Rental ฿3,300 ฿750 paid · ฿3,300 on Dec 21");
    expect(said(html, "sheet-total")).toBe("฿5,000");
  });
  it("a dearer bike: how much more, what was asked and taken, what was paid", () => {
    const html = sheet("out_dearer_bike");
    expect(said(html, "deposit-word")).toBe("฿3,000 more for the Honda CB500X");
    expect(said(html, "deposit-asked")).toBe("Asked ฿5,000 · ฿2,000 taken Dec 20");
    expect(said(html, "sum-rental")).toContain("฿750 paid · ฿2,550 not yet");
  });
  it("what staff typed is a row with its two words", () => {
    const row = said(sheet("returned_deposit"), "charge-s1");
    expect(row).toContain("Damage ฿500 Left mirror");
    // The big button says that already.
    expect(row).not.toContain("Keep it from the deposit");
    expect(row).toContain("Remove this charge");
  });
  it("paid too much: Refund and Keep the money, or a manager", () => {
    expect(said(sheet("returned_paid_too_much"), "paid-too-much")).toBe("Paid too much ฿250 Keep the money");
    const none = { ...sheetSamples.returned_paid_too_much, may: { ...sheetSamples.reserved.may, refund: false, write_off_credit: false } };
    expect(said(view(none), "paid-too-much")).toContain("Ask a manager to refund it.");
  });
  it("the big button's own word doesn't stand at the sum a second time", () => {
    expect(sheet("out_monthly")).not.toContain("sheet-take-payment");
    expect(sheet("returned_deposit")).not.toContain("deposit-give-back");
    expect(said(sheet("returned_deposit"), "sheet-take-payment")).toBe("Take payment");
  });
  it("nothing is asked any more: no line about it", () => {
    expect(sheet("returned_deposit")).not.toContain("deposit-asked");
  });
  it("VAT is the whole order's: once, under the last charge and above the deposit", () => {
    const html = sheet("returned_deposit");
    expect(html.match(/VAT 7%/g)).toHaveLength(1);
    expect(said(html, "sum-rental")).toBe("Rental Paid ฿750");
    expect(said(html, "sum-vat")).toBe("Totals VAT 7% (included) ฿81.78"); // "Totals": for a screen reader only
    const place = (id: string) => html.indexOf(`data-testid="${id}"`);
    expect(place("charge-s1")).toBeLessThan(place("sum-vat"));
    expect(place("sum-vat")).toBeLessThan(place("deposit-sum"));
  });
  it("a word shows only when something is handed in for it", () => {
    const html = view(sheetSamples.returned_deposit, { handlers: {} });
    for (const id of ["deposit-pencil", "sheet-take-payment", "deposit-give-back"]) expect(html).not.toContain(id);
    expect(html).not.toContain(en.StaffCharges.remove);
    expect(sheet("reserved")).toContain("deposit-pencil");
  });
});

describe("the lines", () => {
  it("a bike, its extra with its own X, and the plate that opens the bike list", () => {
    const html = sheet("reserved_several");
    expect(said(html, "rental-r1")).toBe("Honda Click 125i 1กข 4821 3 days ฿750 Second helmet × 2 ฿100 Change dates");
    expect(html).toContain('data-testid="line-remove-r1"');
    expect(html).toContain('data-testid="line-remove-x1"');
    expect(said(html, "rental-r2")).toContain("Assign a bike");
    expect(said(html, "rental-r2")).toContain("Short");
  });
  it("the days stand at the dates; on the line only with several bikes or its own dates", () => {
    expect(sheet("reserved").match(/3 days/g)).toHaveLength(1);
    expect(said(sheet("reserved"), "rental-r1")).not.toContain("days");
    expect(said(sheet("reserved_several"), "rental-r2")).toContain("3 days");
    expect(said(sheet("mixed"), "rental-r2")).toContain("2 days");
    const { order } = sheetSamples.reserved;
    const own = { ...sheetSamples.reserved, order: { ...order, lastReturnAt: "2026-12-24T03:00:00.000Z" } };
    expect(said(view(own), "rental-r1")).toContain("3 days");
  });
  it("no pencil on a saved order's line", () => {
    expect(sheet("reserved")).not.toContain(en.NewOrderForm.price.change);
  });
  it("own dates only where they differ, the state only where there are two", () => {
    const html = sheet("mixed");
    expect(said(html, "rental-r1")).not.toContain("→");
    expect(said(html, "rental-r2")).toContain("Dec 21, 10:00 → Dec 23, 10:00");
    expect(said(html, "rental-r1")).toContain("Out");
    expect(said(sheet("out"), "rental-r1")).not.toContain("Out");
  });
  it("canceled: struck", () => {
    expect(part(sheet("canceled_paid"), "rental-r1")).toContain("line-through");
    expect(sheet("reserved_several")).not.toContain("line-through");
  });
  it("the search only while products can be added", () => {
    const search = <span data-testid="the-search" />;
    expect(sheet("out", { search })).toContain("the-search");
    expect(sheet("returned_done", { search })).not.toContain("the-search");
  });
  it("months in a row, and not", () => {
    expect(monthList([1, 2, 3, 4])).toBe("1–4");
    expect(monthList([3])).toBe("3");
    expect(monthList([1, 3, 4])).toBe("1, 3, 4");
  });
});

describe("who and when", () => {
  it("before pickup fields that open Change dates, then text with Extend", () => {
    expect(part(sheet("reserved"), "sheet-pickup")).toMatch(/^<button/);
    expect(sheet("reserved")).not.toContain("sheet-extend");
    expect(part(sheet("out"), "sheet-pickup")).toMatch(/^<div/);
    expect(said(sheet("out"), "sheet-extend")).toBe("Extend");
  });
  it("nobody yet: Add customer, only when it can be done", () => {
    const { order } = sheetSamples.draft;
    const input = { ...sheetSamples.draft, order: { ...order, customer: null } };
    expect(said(view(input), "add-customer")).toBe(en.AddCustomer.open);
    expect(view(input, { handlers: {} })).not.toContain("add-customer");
  });
  it("Do not rent, with its reason", () => {
    const html = sheet("reserved", { profile: { href: "/demo/customers/k1", doNotRent: true, reason: "Owes a helmet" } });
    expect(said(html, "do-not-rent")).toBe("Do not rent Owes a helmet");
    expect(html).toContain('href="/demo/customers/k1"');
  });
});

describe("the right column", () => {
  it("each part one line on a phone; what is empty isn't there", () => {
    const html = sheet("reserved_paid", { history: <OrderCard title="History">made</OrderCard> });
    expect(part(html, "side-payments")).toContain('aria-expanded="false"');
    expect(said(html, "side-payments")).toContain("฿750 paid");
    expect(html).toContain("side-history");
    expect(html).not.toContain("side-notes");
    expect(html).not.toContain("side-agreement");
  });
  it("all given back again: not 'No payments yet'", () => {
    expect(sheet("canceled_done")).not.toContain(en.OrderPage.payments.none);
    expect(sheet("reserved")).toContain(en.OrderPage.payments.none);
  });
  it("a paper under its payment", () => {
    const html = sheet("reserved_paid", { paperUnder: (id) => <span>paper of {id}</span> });
    expect(said(html, "payment-pay1")).toContain("paper of pay1");
  });
});

describe("few words and no boxes", () => {
  it.each(Object.keys(sheetSamples) as SampleName[])("%s: one filled button at most, no card in the sheet", (name) => {
    const html = sheet(name);
    expect((html.match(/bg-primary(?=[\s"])/g) ?? []).length).toBeLessThanOrEqual(1);
    expect(html).not.toContain("rounded-lg border bg-card");
  });
  it("not saved yet: the same head, a grey Reserve", () => {
    const { main, menu } = unsavedSheet({ customer: false, products: 0, priced: false, can: true, short: 0, couponsHidden: false });
    const f = sheetFormat("en", "THB", "Asia/Bangkok");
    const html = render(
      <SheetFrame
        head={
          <SheetHead title="New order" status="unsaved" statusText="Not saved" bar={<SheetBar main={main} menu={menu} total={null} holdEnds="10:40" f={f} />} />
        }
        who={null}
        lines={null}
        sum={null}
      />,
    );
    expect(said(html, "order-status")).toBe("Not saved");
    expect(part(html, "main-action")).toMatch(/disabled/);
    expect(html).not.toContain(en.OrderPage.header.more);
  });
});
