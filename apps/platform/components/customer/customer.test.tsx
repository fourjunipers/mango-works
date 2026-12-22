/** The Customers components rendered to HTML, in English and Thai (react-dom/server). */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import {
  customerReasons,
  emptyCustomer,
  type CustomerListRow,
  type CustomerTotals,
} from "@/lib/customers";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }) }));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));
vi.mock("../../app/[tenant]/customers/actions", () => ({}));

const { CustomerItem, CustomerList } = await import("@/app/[tenant]/customers/customer-list");
const { CustomersClosed } = await import("./closed");
const { CustomerForm } = await import("./customer-form");
const { ExistingCustomers } = await import("./duplicates");
const { FlagActions, FlagNotice } = await import("./flag-card");
const { ChangesCard, TotalsCards } = await import("./profile-cards");
const { CustomerRefusalMessage } = await import("./refusal");

function render(node: ReactNode, locale: "en" | "th" = "en") {
  return renderToStaticMarkup(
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
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const HTML = "<img src=x onerror=alert(1)>";

describe("totals", () => {
  const thb: CustomerTotals = {
    currency: "THB", orders: 1, charged: 350000, paid: 300000, owed: 50000, credit: 0,
  };

  it("charged ฿3,500 with ฿3,000 paid shows ฿500 owed, as the read answered it", () => {
    const html = render(<TotalsCards totals={[thb]} completedRentals={1} />);
    expect(html).toMatch(/data-testid="charged-THB"[^>]*>฿?(THB\s)?3,500\.00</);
    expect(html).toMatch(/data-testid="paid-THB"[^>]*>฿?(THB\s)?3,000\.00</);
    expect(html).toMatch(/data-testid="owed-THB"[^>]*>฿?(THB\s)?500\.00</);
  });

  it("figures are never worked out here: one that does not add up is shown as it came", () => {
    const html = render(<TotalsCards totals={[{ ...thb, owed: 12300 }]} completedRentals={0} />);
    expect(html).toMatch(/data-testid="owed-THB"[^>]*>[^<]*123\.00</);
    expect(html).not.toMatch(/>[^<0-9]*500\.00</);
  });

  it("two currencies are two blocks, and no figure is their sum", () => {
    const html = render(
      <TotalsCards
        totals={[thb, { currency: "USD", orders: 1, charged: 10000, paid: 0, owed: 10000, credit: 0 }]}
        completedRentals={1}
      />,
    );
    expect(html.match(/<dl/g)).toHaveLength(2);
    expect(html).toMatch(/data-testid="owed-USD"[^>]*>\$100\.00</);
    expect(html.match(/data-testid="owed-/g)).toHaveLength(2);
    expect(text(html)).not.toContain("600.00");
  });
});

describe("what a person typed is shown as text, never as HTML", () => {
  const row: CustomerListRow = {
    id: "c1", full_name: HTML, phone: HTML, email: null, nationality: null, country: null,
    tags: [HTML], do_not_rent: true, do_not_rent_reason: HTML, archived: true, name_key: "x",
  };
  it("in the list, the flag, the changes and the form", () => {
    const flag = { do_not_rent: true, reason: HTML, at: "2026-12-22T00:00:00Z", by: HTML };
    for (const node of [
      <CustomerItem key="1" row={row} slug="bsr" />,
      <FlagNotice key="2" flag={flag} timeZone="UTC" />,
      <ChangesCard
        key="3"
        timeZone="UTC"
        names={new Map()}
        lines={[{ key: "1", at: "2026-12-22T00:00:00Z", actor: null, changes: [{ kind: "flagSet", reason: HTML }, { kind: "field", field: "notes", from: HTML, to: HTML }] }]}
      />,
      <CustomerForm key="4" slug="bsr" initial={{ ...emptyCustomer, full_name: HTML, notes: HTML, tags: [HTML] }} countries={[]} languages={[]} />,
    ]) {
      const html = render(node);
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img");
    }
  });

  it("the list's links hold an id and nothing typed", () => {
    expect([...render(<CustomerItem row={row} slug="bsr" />).matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "/bsr/customers/c1",
    ]);
  });
});

it("the list's search is no form that writes an address: its fields have no name", () => {
  const html = render(<CustomerList slug="bsr" first={{ ok: true, rows: [], next: null }} />);
  expect(html).toContain('type="search"');
  expect(html).not.toMatch(/<input[^>]*\sname=/);
  expect(html).not.toMatch(/<form[^>]*\saction=/);
});

it("every refusal is said in plain words in both languages; a stale one offers Reload, a merged one the other customer", () => {
  for (const locale of ["en", "th"] as const)
    for (const reason of customerReasons) {
      const html = render(
        <CustomerRefusalMessage
          slug="bsr"
          refusal={{ ok: false, reason, ...(reason === "merged" ? { mergedInto: "k1" } : {}) }}
          onReload={() => {}}
        />,
        locale,
      );
      expect(html).toContain('role="alert"');
      expect(html.includes("<button"), reason).toBe(reason === "stale");
      expect(html.includes('href="/bsr/customers/k1"'), reason).toBe(reason === "merged");
    }
});

it("the closed page: not for this role, not available yet, not found, deleted, not read", () => {
  const words = (reason: (typeof customerReasons)[number]) => text(render(<CustomersClosed reason={reason} />));
  expect(words("not_allowed")).toContain("Your role can't see this");
  expect(words("not_available")).toContain("not available yet");
  expect(words("not_found")).toContain("isn't in this shop");
  expect(words("anonymised")).toContain("was deleted");
  expect(words("server_error")).toContain("couldn't be read");
});

it("the flag's buttons: Set when it is off; Change reason and Clear when it is on", () => {
  const of = (on: boolean) =>
    text(
      render(
        <FlagActions
          slug="bsr"
          customerId="c1"
          updatedAt="x"
          flag={{ do_not_rent: on, reason: on ? "r" : null, at: null, by: null }}
        />,
      ),
    );
  expect(of(false)).toContain("Set Do not rent");
  expect(of(false)).not.toContain("Clear");
  expect(of(true)).toContain("Change reason");
  expect(of(true)).toContain("Clear Do not rent");
});

it("every page's components render in Thai with every word translated", () => {
  render(<CustomerForm slug="bsr" customer={{ id: "c1", updatedAt: "x" }} initial={emptyCustomer} countries={[]} languages={[]} />, "th");
  render(<CustomerList slug="bsr" first={{ ok: true, rows: [], next: { name_key: "a", id: "b" } }} />, "th");
  render(<TotalsCards totals={[]} completedRentals={0} />, "th");
});

describe("New order's quick add: possible duplicates", () => {
  const match = {
    id: "00000000-0000-4000-8000-0000000000a1",
    name: "Ann Demo",
    phone: "+66812345678",
    email: null,
    doNotRent: false,
    reason: null,
    archived: false,
    matches: ["phone" as const],
  };
  const draw = (more: Partial<typeof match> | { doNotRent: true; reason: string } = {}, locale: "en" | "th" = "en") =>
    render(
      <ExistingCustomers rows={[{ ...match, ...more }]} slug="bsr" onUse={() => {}} />,
      locale,
    );

  it("says why it matches and offers that customer with one button; saving a new one stays possible", () => {
    const html = draw();
    expect(text(html)).toContain("Same phone");
    expect(text(html)).toContain("You can still save a new customer.");
    expect(html).toMatch(/<button type="button"[^>]*>Use Ann Demo<\/button>/);
  });

  it("Do not rent is on the hint, before the customer is used", () => {
    expect(text(draw({ doNotRent: true, reason: "Unpaid" }))).toContain("Do not rent");
  });

  it("an archived customer can't go on an order: no button, a link to the profile and how to bring them back", () => {
    const html = draw({ archived: true });
    expect(html).not.toContain("<button");
    expect(html).toContain(`href="/bsr/customers/${match.id}"`);
    expect(text(html)).toContain("Bring them back on their profile");
  });

  it("a name is text, and Thai has its own words", () => {
    expect(draw({ name: HTML })).not.toContain("<img");
    expect(text(draw({}, "th"))).toContain("ใช้ Ann Demo");
  });
});
