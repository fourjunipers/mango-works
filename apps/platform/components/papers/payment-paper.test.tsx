/**
 * The one line under a payment (components/papers/payment-paper.tsx), as
 * staff see it: number, Show and Print; "Paper missing" with its button;
 * nothing for a payment that gets no paper.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import type { PaymentPaper as Paper } from "@/lib/papers-data";
import { NewPapers, PaymentPaper } from "./payment-paper";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/app/[tenant]/papers/actions", () => ({ makePaperAction: async () => ({ ok: false, reason: "failed" }) }));

const paper = (more: Partial<Paper> = {}): Paper => ({
  paymentId: "p1",
  paymentKind: "payment",
  amount: 150_000,
  state: "made",
  kind: "TI",
  paper: { id: "d1", code: "TI-2026-00042" },
  ...more,
});
const draw = (node: React.ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="Asia/Bangkok">
      {node}
    </NextIntlClientProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("a payment's paper", () => {
  it("made: its number, Show and Print, each opening the paper in a new tab; no word of VAT", () => {
    const html = draw(<PaymentPaper slug="bsr" paper={paper()} />);
    expect(html).toContain('href="/bsr/papers/d1/pdf"');
    expect(html).toContain('href="/bsr/papers/d1/pdf?print=1"');
    expect(html.match(/target="_blank"/g)).toHaveLength(2);
    expect(text(html)).toContain("TI-2026-00042");
    expect(text(html)).not.toMatch(/VAT|Tax invoice/);
    const thai = text(draw(<PaymentPaper slug="bsr" paper={paper()} />, "th"));
    expect(thai).toContain("ดู");
    expect(thai).toContain("พิมพ์");
  });

  it("missing: says so, with the button that makes it", () => {
    const html = draw(<PaymentPaper slug="bsr" paper={paper({ state: "missing", paper: null })} />);
    expect(text(html)).toBe("Paper missing Make paper");
  });

  it("from before the switch: nothing on the list, the words only where the payment is opened", () => {
    const before = paper({ state: "before_switch", kind: null, paper: null });
    expect(draw(<PaymentPaper slug="bsr" paper={before} />)).toBe("");
    expect(text(draw(<PaymentPaper slug="bsr" paper={before} opened />))).toBe("Taken before papers were switched on");
  });

  it("no paper due, or papers off: nothing", () => {
    for (const state of ["none", "undone", "reversed", "marketplace", "withholds_tax"] as const)
      expect(draw(<PaymentPaper slug="bsr" paper={paper({ state, kind: null, paper: null })} opened />), state).toBe("");
    expect(draw(<PaymentPaper slug="bsr" paper={undefined} />)).toBe("");
  });

  it("a page just opened announces no paper as new", () => {
    expect(draw(<NewPapers slug="bsr" papers={[paper()]} />)).toBe("");
  });
});
