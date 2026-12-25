/** "Paper to" and "Make the paper again" as drawn. NOT the database. */
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import type { OrderBuyer } from "@/lib/papers-buyer";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/app/[tenant]/papers/to/[order]/actions", () => ({
  saveBuyerAction: async () => ({}),
  makeAgainAction: async () => ({}),
}));
const { BuyerForm, PaperToLines } = await import("./buyer-form");
const { MakeAgain } = await import("./make-again");

const draw = (node: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Bangkok">
      {node}
    </NextIntlClientProvider>,
  );
const made = (id: string, kind: "TI" | "RC" | "CN" | "RF" | "DP" | "DR", canceled = false) => ({ id, code: `${kind}-1`, kind, canceled });
const buyer: OrderBuyer = {
  customer_id: "c1",
  saved: null,
  withholds_tax: false,
  may_withhold: true,
  may_stop_withholding: true,
  paper_to: { source: "customer", name: "Anna", address: null, tax_id: null, branch: null },
};

describe("Paper to", () => {
  it("starts with the customer's name and sends back the customer it showed", () => {
    const html = draw(<BuyerForm slug="bsr" order="o1" buyer={buyer} />);
    expect(html).toContain('value="Anna"');
    expect(html).toMatch(/name="customer_id" value="c1"/);
    expect(html).toContain('name="may_tick"');
  });
  it("the tick: not there once there are papers, fixed once money was taken", () => {
    expect(draw(<BuyerForm slug="bsr" order="o1" buyer={{ ...buyer, may_withhold: false }} />)).not.toContain("withholds_tax");
    const fixed = draw(<BuyerForm slug="bsr" order="o1" buyer={{ ...buyer, withholds_tax: true, may_stop_withholding: false }} />);
    expect(fixed).toMatch(/<input[^>]*disabled[^>]*name="withholds_tax"|<input[^>]*name="withholds_tax"[^>]*disabled/);
    expect(fixed).not.toContain('name="may_tick"');
  });
  it("nobody is a walk-in customer; a branch in words", () => {
    expect(draw(<PaperToLines to={{ ...buyer.paper_to, source: "walk_in", name: null }} />)).toContain("Walk-in customer");
    expect(draw(<PaperToLines to={{ ...buyer.paper_to, branch: "00002" }} />)).toContain("Branch 00002");
  });
  it("a paper made already: again, or its original once more", () => {
    const html = draw(<MakeAgain slug="bsr" papers={[made("d1", "TI")]} to={buyer.paper_to} />);
    expect(html).toContain("Make the paper again");
    expect(html).toContain('href="/bsr/papers/d1/pdf?print=original"');
  });
  it("the original once more for every kind of paper, never for a canceled one; made again only an invoice or a receipt", () => {
    for (const kind of ["CN", "RF", "DP", "DR"] as const) {
      const html = draw(<MakeAgain slug="bsr" papers={[made("d1", kind)]} to={buyer.paper_to} />);
      expect(html, kind).toContain("?print=original");
      expect(html, kind).not.toContain("<button");
    }
    const html = draw(<MakeAgain slug="bsr" papers={[made("d1", "TI", true), made("d2", "DP")]} to={buyer.paper_to} />);
    expect(html).not.toContain("d1/pdf");
    expect(html).toContain("d2/pdf");
    expect(draw(<MakeAgain slug="bsr" papers={[made("d1", "TI", true)]} to={buyer.paper_to} />)).toBe("");
  });
});
