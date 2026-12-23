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
  type ExistingCustomer,
} from "@/lib/customers";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }) }));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));
vi.mock("../../app/[tenant]/customers/actions", () => ({}));

const { CustomerItem, CustomerList } = await import("@/app/[tenant]/customers/customer-list");
const { CustomersClosed } = await import("./closed");
const { CustomerForm } = await import("./customer-form");
const { ExistingCustomers } = await import("./duplicates");
const { FlagActions, FlagNotice } = await import("./flag-card");
const { ChangesCard, PossibleDuplicatesCard, TotalsCards } = await import("./profile-cards");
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

it("Do not rent set by someone with no name reads No name yet", () => {
  const notice = (by: string | null, locale: "en" | "th" = "en") =>
    text(render(<FlagNotice flag={{ do_not_rent: true, reason: "Unpaid", at: "2026-12-22T00:00:00Z", by }} timeZone="UTC" />, locale));
  expect(notice("Mali Demo")).toContain("Set by Mali Demo,");
  for (const nobody of [null, " "]) expect(notice(nobody)).toContain("Set by No name yet,");
  expect(notice(null, "th")).toContain(th.Team.noName);
});

it("a change by someone who left the team says so; System is only the system", () => {
  const card = (actor: string | null, locale: "en" | "th" = "en") =>
    text(
      render(
        <ChangesCard
          timeZone="UTC"
          names={new Map([["u1", "Mali Demo"]])}
          lines={[{ key: "1", at: "2026-12-22T00:00:00Z", actor, changes: [{ kind: "created" }] }]}
        />,
        locale,
      ),
    );
  expect(card("u1")).toContain("Mali Demo,");
  expect(card("gone")).toContain("Someone no longer in the team,");
  expect(card("gone")).not.toContain("System");
  expect(card(null)).toContain("System,");
  expect(card("gone", "th")).toContain("ผู้ที่ไม่ได้อยู่ในทีมแล้ว");
});

it("possible duplicates that couldn't be read say so; none found shows nothing", () => {
  const card = (answer: Parameters<typeof PossibleDuplicatesCard>[0]["answer"], locale: "en" | "th" = "en") =>
    render(<PossibleDuplicatesCard slug="bsr" answer={answer} />, locale);
  const failed = card({ ok: false, reason: "server_error" });
  expect(failed).toContain('role="alert"');
  expect(text(failed)).toContain("Possible duplicates");
  expect(text(failed)).toContain("couldn't be read");
  expect(card({ ok: false, reason: "server_error" }, "th")).not.toBe(failed);
  expect(card({ ok: true, rows: [] })).toBe("");
  expect(
    card({ ok: true, rows: [{ id: "c2", full_name: "Ann Demo", phone: null, email: null, archived: false, matches: ["name"] }] }),
  ).toContain('href="/bsr/customers/c2"');
});

describe("someone who may be a customer already", () => {
  const match: ExistingCustomer = {
    id: "00000000-0000-4000-8000-0000000000a1",
    name: "Ann Demo",
    phone: "+66812345678",
    email: null,
    doNotRent: false,
    reason: null,
    archived: false,
    matches: ["phone"],
    updatedAt: "2026-12-22T03:00:00.123456+00:00",
    empty: ["email", "notes", "tags"],
  };
  const typed = { full_name: "Ann D.", phone: "081 234 5678", email: "ann@demo.test", line_id: "ann-line", tags: ["vip", "long"] };
  const draw = (
    more: Partial<ExistingCustomer> = {},
    { place = "order", locale = "en", values = typed, settling = false }: { place?: "order" | "customers"; locale?: "en" | "th"; values?: Partial<typeof typed>; settling?: boolean } = {},
  ) =>
    render(
      <ExistingCustomers
        rows={[{ ...match, ...more }]} slug="bsr" place={place} typed={values} settling={settling}
        onUse={() => {}} onAdd={() => {}} onNew={() => {}}
      />,
      locale,
    );
  const buttons = (html: string) =>
    [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]);

  it("a phone or an email already saved offers three choices, on New order and on Customers", () => {
    for (const place of ["order", "customers"] as const)
      for (const matches of [["phone"], ["email"], ["phone", "name"]] as ExistingCustomer["matches"][])
        expect(buttons(draw({ matches }, { place }))).toEqual([
          "Use Ann Demo",
          "Use Ann Demo and add these details",
          "Add as a new customer",
        ]);
  });

  it("what will be added is shown first: only what is typed here and empty there", () => {
    const html = draw();
    const shown = text(html);
    expect(shown).toContain("Will be added to Ann Demo: Email ann@demo.test Tags vip, long");
    // They have a LINE ID and a phone: those typed here are not added.
    expect(html).not.toContain("ann-line");
    expect(html).not.toContain("081 234 5678");
    expect(html.indexOf("ann@demo.test")).toBeLessThan(html.indexOf("and add these details"));
  });

  it("nothing to add: no such button", () => {
    expect(buttons(draw({}, { values: { full_name: "Ann", phone: "081 234 5678" } }))).toEqual([
      "Use Ann Demo",
      "Add as a new customer",
    ]);
  });

  it("the same name alone stays a hint: nothing to add, no third choice", () => {
    expect(buttons(draw({ matches: ["name"] }))).toEqual(["Use Ann Demo"]);
    const html = draw({ matches: ["name"] }, { place: "customers" });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain(`href="/bsr/customers/${match.id}"`);
    expect(text(html)).toContain("You can still save");
  });

  it("Do not rent is on the hint, before the customer is used", () => {
    expect(text(draw({ doNotRent: true, reason: "Unpaid" }))).toContain("Do not rent");
  });

  it("an archived customer can't go on an order: their profile instead; on Customers they can be used", () => {
    const html = draw({ archived: true });
    expect(buttons(html)).toEqual(["Add as a new customer"]);
    expect(html).toContain(`href="/bsr/customers/${match.id}"`);
    expect(text(html)).toContain("Bring them back on their profile");
    expect(buttons(draw({ archived: true }, { place: "customers" }))).toHaveLength(3);
  });

  it("just appeared: every button says it can't be pressed yet, then none does", () => {
    const off = (html: string) => html.match(/<button[^>]*aria-disabled="true"/g)?.length ?? 0;
    expect(off(draw({}, { settling: true }))).toBe(3);
    expect(off(draw())).toBe(0);
  });

  it("what was typed is text, and Thai has its own words", () => {
    expect(draw({ name: HTML }, { values: { ...typed, email: HTML } })).not.toContain("<img");
    expect(buttons(draw({}, { locale: "th" }))[0]).toBe("ใช้ Ann Demo");
  });
});
