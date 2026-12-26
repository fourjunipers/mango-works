/**
 * The pencil on a line of New order, rendered to HTML (one-order-page.md,
 * part F). Typing, Enter and Esc are in e2e-built/new-order.spec.ts.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import type { LineUnit } from "@mango/core/line-price";
import { LinePrice, readTyped, RefusedLine, withUnread, type LinePriceProps } from "./line-price";

const day: LineUnit = { per: "day", count: 3, qty: 1, extraDays: 0, num: 3, den: 1, before: 75_000, list: 75_000 };
const month: LineUnit = {
  per: "month", count: 2, qty: 1, extraDays: 5, num: 1_300_000, den: 600_000, before: 1_300_000, list: 1_300_000,
};
const render = (over: Partial<LinePriceProps> = {}, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <LinePrice index={0} currency="THB" unit={day} price={null} mayChange onChange={() => {}} onUnread={() => {}} {...over} />
    </NextIntlClientProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

describe("a line's price", () => {
  it("days × price, with the pencil; the list price isn't repeated", () => {
    const html = render();
    expect(text(html)).toBe("3 days × THB 250.00");
    expect(html).toContain('data-testid="new-line-0-price"');
    expect(html).toContain("Change price");
  });
  it("one day, several pieces, months with days, a fixed price", () => {
    expect(text(render({ unit: { ...day, count: 1 } }))).toBe("1 day × THB 750.00".replace("750", "250"));
    expect(text(render({ unit: { ...day, qty: 2, num: 6, before: 30_000, list: 30_000 } }))).toBe("3 days × 2 × THB 50.00");
    expect(text(render({ unit: month }))).toBe("2 months, 5 days: THB 6,000.00 a month");
    expect(text(render({ unit: { ...day, per: "rental", count: 1, num: 1 } }))).toBe("THB 750.00");
    expect(text(render({ unit: { ...day, per: "rental", count: 1, qty: 2, num: 2, before: 100_000, list: 100_000 } }))).toBe("2 × THB 500.00");
  });
  it("without the right to change a price: the words, no button", () => {
    const html = render({ mayChange: false });
    expect(text(html)).toBe("3 days × THB 250.00");
    expect(html).not.toContain("<button");
  });
  it("a price typed: that price, the list price beside it, and the way back", () => {
    const html = render({ price: { each: 22_000, per: "day" } });
    expect(text(html)).toContain("3 days × THB 220.00");
    expect(text(html)).toContain("List price THB 250.00 a day");
    expect(html).toContain('data-testid="new-line-0-price-undo"');
  });
  it("a discount took something off: the list price is said too", () => {
    expect(text(render({ unit: { ...day, before: 67_500 } }))).toBe("3 days × THB 225.00 List price THB 250.00 a day");
  });
  it("the price was refused (no figures): what was typed and the way back stay", () => {
    const html = render({ unit: null, price: { each: 22_000, per: "day" } });
    expect(text(html)).toContain("THB 220.00 a day");
    expect(html).toContain('data-testid="new-line-0-price-undo"');
    expect(render({ unit: null })).toBe("");
  });
  it("the dates made it monthly: the price typed per day is not shown as a monthly one", () => {
    const html = text(render({ unit: month, price: { each: 22_000, per: "day" } }));
    expect(html).toContain("THB 220.00 a day");
    expect(html).not.toContain("220.00 a month");
  });
  it("the field: the price now in it, the list price stays", () => {
    const html = render({ startOpen: true });
    expect(html).toContain('id="line-0-price"');
    expect(html).toContain('value="250.00"');
    expect(text(html)).toContain("Price a day");
    expect(text(html)).toContain("List price THB 250.00 a day");
  });
  it("Thai", () => {
    expect(text(render({}, "th"))).toBe("3 วัน × ฿250.00");
    for (const per of ["hour", "day", "week", "month", "rental"] as const)
      expect(text(render({ unit: { ...day, per }, startOpen: true }, "th"))).toMatch(/[ก-๙]/);
  });
});

describe("a refused price", () => {
  const say = (node: React.ReactNode, locale: "en" | "th" = "en") =>
    text(
      renderToStaticMarkup(
        <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
          {node}
        </NextIntlClientProvider>,
      ),
    );
  it("typed for a day, by the month now: said with both words, naming the line; the pencil stays", () => {
    const price = { each: 22_000, per: "day" } as const;
    expect(say(<RefusedLine index={1} name="Honda Click" reason="price_unit_changed" price={price} unit={month} currency="THB" />)).toBe(
      "Line 2, Honda Click: This price was per day; the rental is now per month.",
    );
    const html = render({ unit: month, price });
    expect(html).toContain('data-testid="new-line-0-price"');
    expect(html).toContain('data-testid="new-line-0-price-undo"');
  });
  it("more than eleven times what the line comes to now: how much at most", () => {
    expect(
      say(<RefusedLine index={0} name="Honda Click" reason="price_over_limit" price={{ each: 300_000, per: "day" }} unit={{ ...day, before: 67_500 }} currency="THB" />),
    ).toBe("Line 1, Honda Click: That is more than eleven times the price. At most THB 2,475.00 a day.");
  });
  it("every unit has its words, in Thai too; another refusal, or a line without a price: nothing", () => {
    for (const per of ["hour", "day", "week", "month", "rental"] as const)
      for (const locale of ["en", "th"] as const)
        expect(
          say(<RefusedLine index={0} name="A" reason="price_unit_changed" price={{ each: 1, per }} unit={{ ...day, per: per === "day" ? "week" : "day" }} currency="THB" />, locale),
        ).toMatch(locale === "en" ? /^Line 1, A: This price was .+; the rental is now .+\.$/ : /[ก-๙]/);
    expect(say(<RefusedLine index={0} name="A" reason="cant_be_priced" price={null} unit={null} currency="THB" />)).toBe("");
  });
  it("holds Reserve back for its own line: another line's answer doesn't let it through", () => {
    const refused = withUnread([], 0, true);
    expect(withUnread(refused, 1, false)).toEqual([0]);
    expect(withUnread(refused, 1, false)).toBe(refused);
    expect(withUnread(withUnread(refused, 1, true), 0, false)).toEqual([1]);
    expect(withUnread(refused, 0, false)).toEqual([]);
  });
});

describe("what was typed", () => {
  it("lower or higher is a change; the same, or nothing, is none", () => {
    expect(readTyped("220", "THB", day)).toEqual({ ok: true, price: { each: 22_000, per: "day" } });
    expect(readTyped("0", "THB", day)).toEqual({ ok: true, price: { each: 0, per: "day" } });
    expect(readTyped("300", "THB", day)).toEqual({ ok: true, price: { each: 30_000, per: "day" } });
    expect(readTyped("2750", "THB", day)).toEqual({ ok: true, price: { each: 275_000, per: "day" } });
    expect(readTyped("250", "THB", day)).toEqual({ ok: true, price: null });
    expect(readTyped("  ", "THB", day)).toEqual({ ok: true, price: null });
  });
  it("more than eleven times the price, or no number: refused at the field", () => {
    expect(readTyped("2750.01", "THB", day)).toEqual({ ok: false, why: "tooMuch" });
    expect(readTyped("abc", "THB", day)).toEqual({ ok: false, why: "invalid" });
    expect(readTyped("-5", "THB", day)).toEqual({ ok: false, why: "invalid" });
  });
});
