/** The pencil on a saved order's line (one-order-page.md, 14.4), as HTML. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { SavedPencil, ShownPrice } from "@/lib/line-price-words";
import { reservedOrder } from "@/lib/order-view-fixtures";
import { HistoryCard } from "./history-card";
import { LinePriceSaved } from "./line-price-saved";
import { OrderLines } from "./order-lines";

const render = (node: ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(e) => {
        throw e;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const click: SavedPencil = {
  rentalId: "r1", lineId: "l1", per: "day", each: 25000, list: 25000, scopes: ["line"], typed: false,
};
const never = () => {
  throw new Error("nothing is sent by a render");
};
const pencil = (p: SavedPencil, start?: { text: string; shown?: ShownPrice; refusal?: string }) => (
  <LinePriceSaved pencil={p} currency="THB" preview={never} save={never} onDone={never} start={start} />
);

describe("LinePriceSaved", () => {
  it("closed: the price it has, and the list price only when it is another", () => {
    expect(text(render(pencil(click)))).toBe("THB 250.00 a day");
    expect(text(render(pencil({ ...click, each: 22000, typed: true })))).toBe("THB 220.00 a day List price THB 250.00 a day");
  });

  it("open: the field, the list price, and no Save before the figures are there", () => {
    const html = render(pencil(click, { text: "220" }));
    expect(text(html)).toContain("Price a day List price THB 250.00 a day Working it out…");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    expect(html).not.toContain('type="radio"');
  });

  it("says what is too much paid or more to pay, the figure that is stored", () => {
    const paid = render(pencil(click, { text: "220", shown: { difference: -9000, balance: -9000 } }));
    expect(text(paid)).toContain("THB 90.00 too much paid");
    expect(paid).not.toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    expect(text(render(pencil(click, { text: "300", shown: { difference: 15000, balance: 15000 } })))).toContain(
      "THB 150.00 more to pay",
    );
  });

  it("a monthly line: From now on first and chosen, then This month", () => {
    const html = render(pencil({ ...click, per: "month", each: 600000, list: 600000, scopes: ["from", "month"] }, { text: "5500" }));
    expect(text(html)).toMatch(/From now on This month/);
    const [first, second] = html.match(/<input type="radio"[^>]*>/g)!;
    expect(first).toContain("checked");
    expect(second).not.toContain("checked");
  });

  it("the last month alone says that it is this month's, with nothing to choose", () => {
    const html = render(pencil({ ...click, per: "month", scopes: ["month"] }, { text: "5500" }));
    expect(text(html)).toContain("This month");
    expect(html).not.toContain('type="radio"');
  });

  it("a refusal, a price that is no number, and one it has no words for", () => {
    expect(text(render(pencil(click, { text: "9000", refusal: "price_over_limit" })))).toContain("more than eleven times");
    expect(text(render(pencil(click, { text: "abc" })))).toContain("Type the price as a number");
    expect(text(render(pencil(click, { text: "220", refusal: "something_new" })))).toContain("The price was not saved");
  });

  it("reads in Thai", () => {
    expect(text(render(pencil(click, { text: "220", shown: { difference: -9000, balance: -9000 } }), "th"))).toContain(
      "ชำระเกินมา",
    );
  });
});

describe("the pencil on the order's lines", () => {
  const rental = reservedOrder.rentals[0];
  const line = { ...rental.lines[0], listPrice: 75000, pencil: { ...click, lineId: rental.lines[0].id, each: 22000 } };
  const order = { ...reservedOrder, rentals: [{ ...rental, lines: [line] }] };
  it("stands on its line, and the list price is said once", () => {
    const html = render(<OrderLines order={order} linePrice={(p) => pencil(p)} />);
    expect(html).toContain(`pencil-line-${line.id}`);
    expect(html).not.toContain("line-through");
  });
  it("a page that gives no pencil shows the line as before", () => {
    const html = render(<OrderLines order={order} />);
    expect(html).not.toContain("pencil-line-");
    expect(html).toContain("line-through");
  });
});

describe("History of a price typed on a saved line", () => {
  const said = (detail: Record<string, unknown>, locale: "en" | "th" = "en") =>
    text(
      render(
        <HistoryCard
          events={[{ at: "2026-12-26T03:00:00Z", event: "change_line_price", by: "Ploy", detail }]}
          currency="THB"
          timeZone="UTC"
        />,
        locale,
      ),
    );
  const base = { product_name: "Honda Click 125i", each: 22000, per: "day", scope: "line", back_to_list: false, percent_bp: -1200 };
  it("under the list, over it, for one month, and back to the list", () => {
    expect(said(base)).toContain("Price of Honda Click 125i: THB 220.00 a day (12% under the list)");
    expect(said({ ...base, each: 30000, percent_bp: 2000 })).toContain("THB 300.00 a day (20% over)");
    expect(said({ ...base, each: 550000, per: "month", scope: "month", percent_bp: -833 })).toMatch(
      /THB 5,500.00 a month \(8\.\d+% under the list\), for this month only/,
    );
    expect(said({ ...base, back_to_list: true, percent_bp: 0 })).toContain("Price of Honda Click 125i set back to the list price");
    expect(said(base)).toContain("by Ploy");
    expect(said(base, "th")).toContain("ต่ำกว่าราคาปกติ");
  });
});
