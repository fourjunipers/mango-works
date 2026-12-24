/**
 * "Add customer" on the order page, rendered to HTML (no DOM in these
 * tests): the card's button, what the sheet says in each state, the history
 * line. The presses themselves are in e2e-built/order-add-customer.spec.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { FIXTURE_NOW, reservedOrder } from "@/lib/order-view-fixtures";
import type { CustomerHit } from "@/app/[tenant]/new-order/actions";
import type { OrderView } from "@/lib/order-view";
import { AddCustomerView, type AddCustomerViewProps } from "./add-customer";
import { CustomerCard } from "./customer-card";
import { HistoryCard } from "./history-card";
import { OrderPageView } from "./order-page-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/[tenant]/new-order/actions", () => ({}));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));
vi.mock("@/app/[tenant]/orders/[id]/customer-actions", () => ({}));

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
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");

const none: OrderView = { ...reservedOrder, customer: null };
const anna: CustomerHit = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Anna Berg",
  phone: "+66812345678",
  email: null,
  doNotRent: false,
  reason: null,
};
const view = (props: Partial<AddCustomerViewProps> = {}, locale: "en" | "th" = "en") =>
  render(
    <AddCustomerView
      slug="shop"
      from="card"
      order={none}
      picked={null}
      refusal={null}
      lostId={null}
      sending={false}
      onPick={() => {}}
      onAdd={() => {}}
      onClose={() => {}}
      {...props}
    />,
    locale,
  );
const addButton = (html: string) => /<button[^>]*data-testid="add-to-order"[^>]*>/.exec(html)?.[0];

describe("the customer card", () => {
  it("no customer: Add customer, and that one is needed before pickup", () => {
    const html = render(<CustomerCard customer={null} onAdd={() => {}} />);
    expect(text(html)).toContain("Add customer");
    expect(text(html)).toContain("A customer is needed before pickup.");
  });
  it("without the handler (closed, or made online): no button", () => {
    expect(render(<CustomerCard customer={null} />)).not.toContain("<button");
  });
  it("a customer is there: no button, whatever is passed", () => {
    expect(
      render(<CustomerCard customer={reservedOrder.customer} onAdd={() => {}} />),
    ).not.toContain("<button");
  });
  it("the page passes the handler on", () => {
    const html = render(
      <OrderPageView order={none} now={FIXTURE_NOW} handlers={{ onAddCustomer: () => {} }} />,
    );
    expect(html).toContain('data-testid="add-customer"');
  });
});

describe("the sheet", () => {
  it("opens with New order's search and new customer; the button waits for a customer", () => {
    const html = view();
    expect(html).toContain('id="customer-search"');
    expect(text(html)).toContain("Add a new customer");
    expect(addButton(html)).toContain(` disabled=""`);
    expect(html).not.toContain('data-testid="pickup-needs-customer"');
  });
  it("opened by Pick up, it says what is missing", () => {
    expect(text(view({ from: "pickup" }))).toContain(
      "This order has no customer yet, so it can't be picked up.",
    );
  });
  it("a picked customer: the button is on; off again while it is sent", () => {
    expect(addButton(view({ picked: anna }))).not.toContain(` disabled=""`);
    expect(addButton(view({ picked: anna, sending: true }))).toContain(` disabled=""`);
  });
  it("'Do not rent' with its reason, and the button stays on", () => {
    const html = view({ picked: { ...anna, doNotRent: true, reason: "Crashed twice" } });
    expect(html).toContain('data-testid="do-not-rent"');
    expect(text(html)).toContain("Crashed twice");
    expect(addButton(html)).not.toContain(` disabled=""`);
  });
  it.each([
    ["no_answer", "Pressing again never adds them twice"],
    ["coupon_used_up", "already used this order's coupon as often as it allows"],
    ["order_closed", "canceled or archived in the meantime"],
    ["hold_expired", "press the button again to add the customer"],
    ["customer_anonymised", "This customer was deleted"],
    ["not_allowed", "Your role"],
  ])("refused %s: said in the sheet, and the customer stays picked", (reason, words) => {
    const html = view({ picked: anna, refusal: { ok: false, reason } });
    expect(text(html)).toContain(words);
    expect(text(html)).toContain("Anna Berg");
  });
  it("merged: offers the customer they became", () => {
    const html = view({
      picked: anna,
      refusal: { ok: false, reason: "customer_merged", mergedInto: { ...anna, name: "Anna B." } },
    });
    expect(text(html)).toContain("This customer was merged into Anna B..");
    expect(text(html)).toContain("Use Anna B.");
  });
  it("a colleague was first: names who is there, and offers nothing but Close", () => {
    const html = view({ order: reservedOrder, picked: anna });
    expect(text(html)).toContain(
      `This order already has a customer: ${reservedOrder.customer!.name}.`,
    );
    expect(addButton(html)).toBeUndefined();
    expect(html).not.toContain('id="customer-search"');
  });
  it("refused customer_there, before the page is read again: said without a name", () => {
    const html = view({ picked: anna, refusal: { ok: false, reason: "customer_there" } });
    expect(text(html)).toContain("This order already has a customer.");
    expect(addButton(html)).toBeUndefined();
  });
  it("a lost answer that was saved after all", () => {
    const html = view({ order: reservedOrder, lostId: reservedOrder.customer!.id });
    expect(text(html)).toContain(`It was saved: ${reservedOrder.customer!.name} is on this order.`);
  });
  it("Thai has every line", () => {
    for (const reason of ["no_answer", "coupon_used_up", "order_closed", "hold_expired", "customer_there"])
      expect(view({ picked: anna, refusal: { ok: false, reason } }, "th")).toMatch(/[ก-๙]/);
    expect(view({ from: "pickup" }, "th")).toMatch(/[ก-๙]/);
  });
});

describe("the history", () => {
  const line = (detail: Record<string, unknown>) =>
    text(
      render(
        <HistoryCard
          events={[{ at: "2026-12-24T03:00:00Z", event: "save", by: "Somchai", detail }]}
          currency="THB"
          timeZone="Asia/Bangkok"
        />,
      ),
    );
  it("a customer added: says so, and by whom", () => {
    const html = line({ customer_changed: true, notes_changed: false });
    expect(html).toContain("Customer added");
    expect(html).toContain("Somchai");
  });
  it("any other save as before", () => {
    expect(line({ customer_changed: false, notes_changed: true })).toContain("Order saved");
  });
});
