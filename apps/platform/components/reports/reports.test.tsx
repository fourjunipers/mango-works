/**
 * The reports' parts, rendered to HTML (no DOM test setup in apps/platform:
 * react-dom/server). What each shows for an answer of the database, and that
 * a read that failed shows no figure at all. The figures themselves are held
 * to the ledger in tests/db/report-screens.test.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { parseReportQuery } from "@/lib/report-query";
import { cashBox } from "@/lib/report-view";
import type { CashCheck, CashSentence, Read, ReadProblem } from "@/lib/sales-data";
import { cashCheck, cashOut, listRow, owed, summary } from "@/lib/sales-fixtures";
import { resolvePeriod, type SalesPeriod } from "@/lib/sales-period";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
  usePathname: () => "/bsr/reports/sales",
}));
vi.mock("@/app/[tenant]/reports/sales/actions", () => ({ moreSales: async () => null }));

const { PeriodBar, PeriodLine } = await import("./period-bar");
const { SalesFigures } = await import("./sales-figures");
const { CashCheckCard } = await import("./cash-check");
const { SalesList } = await import("./sales-list");
const { OwedView } = await import("./owed-view");
const { CashOutView } = await import("./cash-out-view");
const { FilterNote } = await import("./filters");

type Locale = "en" | "th";
const html = (node: ReactNode, locale: Locale = "en") =>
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
const text = (node: ReactNode, locale: Locale = "en") =>
  html(node, locale)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");

const q = (params: Record<string, string> = {}) => parseReportQuery(params);
const period = (...args: Parameters<typeof resolvePeriod>) => resolvePeriod(...args) as SalesPeriod;
const month = period("month", "2026-12-23");
const day = period("own", "2026-12-23", { from: "2026-12-22", to: "2026-12-22" });
const ready = <T,>(data: T): Read<T> => ({ kind: "ready", data });
const problems: ReadProblem[] = ["failed", "unavailable", "invalid", "not_allowed", "not_found", "remainder"];
/** Any amount: "฿0.00", "0.00", "1,970.00". */
const FIGURE = /฿|\d[.,]\d\d/;

describe("the period", () => {
  it("not finished is said on both sides", () => {
    const line = text(<PeriodLine period={month} />);
    expect(line).toContain("Dec 1, 2026 to Dec 23, 2026, not finished: today is still running");
    const page = text(<SalesFigures slug="bsr" query={q({ period: "month" })} period={month} read={ready(summary())} />);
    expect(page).toContain("Compared with Nov 1, 2026 to Nov 23, 2026, with the whole of Nov 23");
  });
  it("a day that is over says nothing of it", () => {
    expect(text(<PeriodLine period={day} />)).not.toContain("not finished");
    const page = text(<SalesFigures slug="bsr" query={q()} period={day} read={ready(summary())} />);
    expect(page).toContain("Compared with Mon, Dec 21, 2026");
    expect(page).not.toContain("whole of");
  });
  it("own dates that are no period are said beside their boxes, with the focus on the message", () => {
    const own = q({ period: "own", from: "2026-12-05", to: "2026-12-01" });
    const bar = html(<PeriodBar slug="bsr" report="sales" query={own} period={{ problem: "order" }} today="2026-12-23" />);
    expect(bar).toContain("The last day is before the first day.");
    expect(bar).toMatch(/role="alert"[^>]*tabindex="-1"|tabindex="-1"[^>]*role="alert"/);
    expect(bar).toContain('value="2026-12-05"');
  });
  it("the choices keep the filters", () => {
    const bar = html(<PeriodBar slug="bsr" report="sales" query={q({ method: "cash" })} period={month} today="2026-12-23" />);
    expect(bar).toContain('href="/bsr/reports/sales?period=week&amp;method=cash"');
    expect(bar).toContain('name="method" value="cash"');
  });
});

describe("the figures", () => {
  const page = text(<SalesFigures slug="bsr" query={q()} period={day} read={ready(summary())} />);
  it("the total, its VAT, before VAT, who paid, and the change", () => {
    expect(page).toContain("Sales ฿3,170.00");
    expect(page).toContain("VAT in it ฿207.38");
    expect(page).toContain("Before VAT ฿2,962.62");
    expect(page).toContain("Orders that paid 4");
    expect(page).toContain("฿900.00");
    expect(page).toContain("+฿2,270.00 (+252.2%)");
  });
  it("by method, and what was kept from deposits", () => {
    expect(page).toContain("Cash ฿1,970.00 Received ฿2,270.00 · Refunded ฿300.00");
    expect(page).toContain("Kept from deposits ฿1,200.00");
    expect(page).not.toContain("card holds");
    expect(page).toContain("Taken back or returned by the bank ฿0.00");
  });
  it("deposits stand apart", () => {
    expect(page).toContain("Deposits, not sales");
    expect(page).toContain("Taken ฿3,000.00");
    expect(page).toContain("Kept by the shop ฿1,200.00");
  });
  it("credit kept and tax withheld only when there is any", () => {
    expect(page).not.toMatch(/Credit kept|Tax withheld/);
    const s = summary();
    const some = text(
      <SalesFigures slug="bsr" query={q()} period={day} read={ready({ ...s, totals: { ...s.totals, credit_kept: 60000 } })} />,
    );
    expect(some).toContain("Credit kept ฿600.00");
    expect(some).not.toContain("Tax withheld");
  });
  it("no per cent when there was nothing before", () => {
    const s = summary();
    const none = text(
      <SalesFigures slug="bsr" query={q()} period={day} read={ready({ ...s, compare: { ...s.compare, sales: 0 }, change: 317000 })} />,
    );
    expect(none).toContain("+฿3,170.00");
    expect(none).not.toContain("%");
  });
  it("day by day opens the day and keeps the filters; by month above 31 days", () => {
    const some = html(<SalesFigures slug="bsr" query={q({ period: "month", method: "cash" })} period={month} read={ready(summary())} />);
    expect(some).toContain('href="/bsr/reports/sales?period=own&amp;from=2026-12-22&amp;to=2026-12-22&amp;method=cash"');
    const year = period("year", "2026-12-23");
    const long = html(<SalesFigures slug="bsr" query={q({ period: "year" })} period={year} read={ready(summary())} />);
    expect(long).toContain("Month by month");
    // December so far: cut to the period's own end.
    expect(long).toContain("from=2026-12-01&amp;to=2026-12-23");
  });
  it.each(problems)("%s: says so, and shows no figure", (kind) => {
    const page = text(<SalesFigures slug="bsr" query={q()} period={day} read={{ kind }} />);
    expect(page).toContain(en.Reports.problem[kind]);
    expect(page).not.toMatch(FIGURE);
  });
  it("a failed read offers to try again", () => {
    expect(html(<SalesFigures slug="bsr" query={q()} period={day} read={{ kind: "failed" }} />)).toMatch(/<button[^>]*>[^<]*(<[^>]+>)*[^<]*Try again/);
  });
});

describe("a filtered page", () => {
  it("says so beside the total", () => {
    const note = text(<FilterNote parts={["Patong", "Cash"]} method />);
    expect(note).toContain("Filtered: Patong, Cash. This is not the whole of the shop's sales.");
    expect(note).toContain("Rows without a method are left out");
    expect(html(<FilterNote parts={[]} />)).toBe("");
  });
});

describe("where the cash comparison stands", () => {
  const places = [
    { id: "11111111-1111-4111-8111-111111111111", name: "Patong", timezone: "Asia/Bangkok" },
    { id: "99999999-9999-4999-8999-999999999999", name: "Kata", timezone: "Asia/Bangkok" },
  ];
  const [patong, kata] = places;
  it("stays with a location chosen, and is that location's", () => {
    expect(cashBox(q({ place: kata.id }), day, places)).toEqual({ kind: "day", place: kata, choose: false });
  });
  it("with every location shown it starts with the default and asks for one", () => {
    expect(cashBox(q(), day, places)).toEqual({ kind: "day", place: patong, choose: true });
    expect(cashBox(q({ drawer: kata.id }), day, places)).toEqual({ kind: "day", place: kata, choose: true });
    expect(cashBox(q(), day, [patong])).toEqual({ kind: "day", place: patong, choose: false });
  });
  it("goes with a method or a person", () => {
    expect(cashBox(q({ method: "cash" }), day, places)).toBeNull();
    expect(cashBox(q({ who: kata.id }), day, places)).toBeNull();
  });
  it("asks for one day when there are several", () => {
    expect(cashBox(q(), month, places)).toEqual({ kind: "days" });
  });
  it("a location that is not the shop's is not another one's comparison", () => {
    expect(cashBox(q({ drawer: "aaaaaaaa-1111-4111-8111-111111111111" }), day, places)).toBeNull();
  });
});

describe("the cash comparison", () => {
  const show = (check: Partial<CashCheck> = {}, locale: Locale = "en") =>
    text(<CashCheckCard slug="bsr" read={ready(cashCheck(check))} place="Patong" day="2026-12-22" />, locale);
  const one = (sentence: Partial<CashSentence>, check: Partial<CashCheck> = {}) =>
    show({ ...check, sentences: [{ ...cashCheck().sentences[0], day: null, close_id: null, ...sentence }] });

  it("the plan's 22 December", () => {
    const page = show();
    expect(page).toContain("This report ฿1,970.00");
    expect(page).toContain("The cash close ฿2,170.00");
    expect(page).toContain("Difference −฿200.00");
    expect(page).toContain("฿700.00 was counted in the close of Dec 23, Patong.");
    expect(page).toContain("This close also counted ฿900.00 from Dec 21.");
    expect(page).toContain("Opening float, cash paid out");
  });
  it.each([
    [true, "2026-12-23", "฿700.00 is not counted yet. The next close counts it."],
    [true, "2026-12-21", "฿700.00 is not counted yet. A close on or after Dec 22 counts it."],
    [false, "2026-12-22", "฿700.00 is not counted yet. It is counted only if the first close is made today."],
    [false, "2026-12-23", "฿700.00 is not counted yet. It is counted only if the first close is made today."],
    [false, "2026-12-21", "฿700.00 is not counted yet. It is counted only if the first close is made by Dec 22, and then by a close on or after that day."],
  ])("not counted yet: ever closed %s, today %s", (ever_closed, today, words) => {
    const page = one({ kind: "not_counted_yet" }, { ever_closed, today });
    expect(page).toContain(words);
    if (!ever_closed) expect(page).not.toContain("The next close counts it");
  });
  it("before the first close, and an order that belongs elsewhere now", () => {
    expect(one({ kind: "before_first_close" })).toContain("฿700.00 is from before the first close. No close counts it.");
    expect(one({ kind: "also_from_other_place", location_name: "Kata" })).toContain("This close also counted ฿700.00. It now belongs to Kata.");
  });
  it("a day with no close has no 0.00 of a close, and no difference", () => {
    const page = show({ close: null, sales: { page: 197000, close: 0, difference: 197000 }, sentences: [] });
    expect(page).toContain("This day has not been closed.");
    expect(page).not.toMatch(/The cash close ฿|Difference/);
  });
  it("deposits in cash are compared apart", () => {
    const page = show({ deposits: { page: 300000, close: 0, difference: 300000 } });
    expect(page).toMatch(/Cash deposits This report ฿3,000.00 The cash close ฿0.00 Difference ฿3,000.00/);
  });
  it("a remainder says the comparison could not be made, and gives no figure", () => {
    const page = text(<CashCheckCard slug="bsr" read={{ kind: "remainder" }} place="Patong" day="2026-12-22" />);
    expect(page).toContain("The comparison with the cash close could not be made for this day");
    expect(page).not.toMatch(FIGURE);
  });
});

describe("the list", () => {
  const list = (over: Partial<Parameters<typeof SalesList>[0]> = {}) => (
    <SalesList
      slug="bsr"
      filters={{ from: "2026-12-01", to: "2026-12-23", compare_from: "2026-11-01", compare_to: "2026-11-23" }}
      currency="THB"
      manyPlaces={false}
      first={ready({ ok: true as const, rows: [listRow()], next: null })}
      totals={ready({ ...summary().totals, rows: 1 })}
      {...over}
    />
  );
  const rows = (...all: ReturnType<typeof listRow>[]) => ready({ ok: true as const, rows: all, next: null });

  it("a row: the time at its place, the order as the link, who and how much", () => {
    const page = text(list());
    expect(page).toContain("Dec 23, 10:00");
    expect(page).toMatch(/Order #1042 Anna Smith/);
    expect(page).toContain("Payment · Cash · Nok");
    expect(page).toContain("฿1,070.00");
    expect(page).not.toContain("not a sale");
    expect(html(list())).toContain('href="/bsr/orders/44444444-4444-4444-8444-444444444444"');
  });
  it("a deposit is marked not a sale, and so is tax withheld under cash", () => {
    const deposit = listRow({ line: "deposit_taken", is_sale: false, amount: 300000, sales: 0, deposits: 300000, vat: 0, before_vat: 0 });
    expect(text(list({ first: rows(deposit) }))).toMatch(/Deposit taken · Cash · Nok.*not a sale/);
    const tax = listRow({ line: "tax_withheld", is_sale: false, amount: 50000, sales: 0, tax_withheld: 50000, vat: 0, before_vat: 0 });
    expect(text(list({ first: rows(tax) }))).toMatch(/Tax withheld · Cash · Nok.*not a sale/);
  });
  it("on a phone the time stands in the second line, and a kept deposit says so once", () => {
    // Two lines: the order with its amount, then all the rest.
    expect(html(list())).toMatch(/lg:hidden[^>]*>Dec 23, 10:00/);
    const kept = listRow({ line: "kept_from_deposit", method: "deposit" });
    const page = text(list({ first: rows(kept) }));
    expect(page).toContain("Kept from the deposit · Nok");
    expect(page).not.toContain("From a deposit");
  });
  it("a row typed on another day says when", () => {
    expect(text(list({ first: rows(listRow({ day: "2026-12-21", entered_day: "2026-12-22" })) }))).toContain("Entered Dec 22");
    expect(text(list())).not.toContain("Entered");
  });
  it("a refund has its minus, a person without a name is not left out", () => {
    const page = text(list({ first: rows(listRow({ line: "refund", amount: -30000, sales: -30000, recorded_by_name: null })) }));
    expect(page).toContain("−฿300.00");
    expect(page).toContain("Refund · Cash · No name yet");
    expect(text(list({ first: rows(listRow({ recorded_by: null, recorded_by_name: null })) }))).not.toContain("No name yet");
  });
  it("four sums at the foot, of every row and not of those shown", () => {
    const page = text(list({ totals: ready({ ...summary().totals, rows: 2345, sales: 107000, deposits: 300000 }), first: ready({ ok: true as const, rows: [listRow()], next: { at: "x", id: "y" } }) }));
    expect(page).toContain("All 2,345 rows of this period");
    expect(page).toContain("Sales ฿1,070.00 Deposits ฿3,000.00 Credit kept ฿0.00 Tax withheld ฿0.00");
    expect(page).not.toContain("4,070");
    expect(page).toContain("1 of 2,345 shown");
    expect(page).toContain("Show 50 more");
  });
  it("sums that could not be read are not 0.00", () => {
    const page = text(list({ first: rows(), totals: { kind: "failed" } }));
    expect(page).toContain("The sums could not be read.");
    expect(page).not.toMatch(FIGURE);
  });
  it("a list that ends short of its count says so", () => {
    expect(text(list({ totals: ready({ ...summary().totals, rows: 2 }) }))).toContain("The figures changed while this list was read.");
  });
  it("a list that could not be read is not an empty one", () => {
    const page = text(list({ first: { kind: "failed" } }));
    expect(page).toContain(en.Reports.problem.failed);
    expect(page).not.toContain("No payments in this period");
  });
});

describe("money owed", () => {
  const view = (read: Parameters<typeof OwedView>[0]["read"]) => (
    <OwedView slug="bsr" query={q()} read={read} timezone="Asia/Bangkok" manyPlaces />
  );
  it("the four sums, when they were read, and each order", () => {
    const page = text(view(ready(owed())));
    expect(page).toContain("As of Dec 23, 14:05");
    expect(page).toContain("Due now ฿570.00 1 order");
    expect(page).toContain("Due later ฿11,000.00");
    expect(page).toContain("Credit of customers ฿600.00");
    expect(page).toContain("Deposits held ฿3,000.00");
    expect(page).toContain("An order on hold counts as due until its hold runs out.");
    expect(page).toMatch(/Order #1042 Anna Smith/);
    expect(page).toContain("since Dec 20");
    expect(page).toContain("next on Jan 1");
  });
  it("pages: the sums cover every order whatever the page", () => {
    const page = html(view(ready(owed({ page: 2, total: 120 }))));
    expect(page).toContain("Page 2 of 3");
    expect(page).toContain("/bsr/reports/owed?page=3");
    expect(page).toContain('href="/bsr/reports/owed"');
  });
  it("a page past the end says so, and is not a shop nobody owes", () => {
    const page = text(view(ready(owed({ page: 9, total: 120, rows: [] }))));
    expect(page).toContain("There are no orders on this page of the list.");
    expect(page).not.toContain("No order owes anything");
  });
  it("a failed read shows no figure", () => {
    expect(text(view({ kind: "failed" }))).not.toMatch(FIGURE);
  });
});

describe("cash paid out", () => {
  const view = (read: Parameters<typeof CashOutView>[0]["read"]) => <CashOutView slug="bsr" query={q()} period={month} read={read} />;
  it("the plan's example, every kind", () => {
    const page = text(view(ready(cashOut())));
    expect(page).toContain("Cash paid out ฿1,490.00 3 entries");
    expect(page).toContain("Fuel 1 entry ฿240.00");
    expect(page).toContain("Parts 1 entry ฿1,150.50");
    expect(page).toContain("Repair 0 entries ฿0.00");
    expect(page).toContain("never take this off a profit");
  });
  it("a kind the app does not know is shown, not left out", () => {
    expect(text(view(ready(cashOut({ by_kind: [{ kind: "tolls", amount: 5000, count: 1 }] }))))).toContain("Another kind (tolls) 1 entry ฿50.00");
  });
  it("a failed read shows no figure", () => {
    expect(text(view({ kind: "failed" }))).not.toMatch(FIGURE);
  });
});

describe("in Thai", () => {
  it("every part is in Thai", () => {
    const all = text(
      <>
        <SalesFigures slug="bsr" query={q()} period={day} read={ready(summary())} />
        <CashCheckCard slug="bsr" read={ready(cashCheck())} place="ป่าตอง" day="2026-12-22" />
        <OwedView slug="bsr" query={q()} read={ready(owed())} timezone="Asia/Bangkok" manyPlaces={false} />
        <CashOutView slug="bsr" query={q()} period={day} read={ready(cashOut())} />
      </>,
      "th",
    );
    expect(all).toContain("ยอดขาย");
    expect(all.replace(/VAT|Patong|Anna Smith|Nok/g, "")).not.toMatch(/[A-Za-z]{3,}/);
  });
});
