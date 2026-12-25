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
import { PapersOnTop } from "./order-papers";
import { newSince, NewPaperLines, NewPapers, PaymentPaper } from "./payment-paper";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/app/[tenant]/papers/actions", () => ({ makePaperAction: async () => ({ ok: false, reason: "failed" }) }));

const paper = (more: Partial<Paper> = {}): Paper => ({
  paymentId: "p1",
  paymentKind: "payment",
  amount: 150_000,
  state: "made",
  kind: "TI",
  paper: { id: "d1", code: "TI-2026-00042", canceled: false },
  ...more,
});
const draw = (node: React.ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="Asia/Bangkok">
      {node}
    </NextIntlClientProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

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
    expect(draw(<NewPapers slug="bsr" currency="THB" papers={[paper()]} />)).toBe("");
  });

  it("papers that couldn't be read when the page was opened are not new at the next reading; what comes after them is", () => {
    const [old, older, fresh, last] = ["p1", "p2", "p3", "p4"].map((paymentId) => paper({ paymentId }));
    // null: they couldn't be read.
    let seen = newSince(null, null);
    expect(seen).toBeNull();
    seen = newSince(seen, [old!, older!]);
    expect(seen).toEqual({ all: ["p1", "p2"], fresh: [] });
    // Nothing came: the very same, so the page isn't drawn again for it.
    expect(newSince(seen, [old!, older!])).toBe(seen);
    seen = newSince(seen, [old!, older!, fresh!]);
    expect(seen?.fresh).toEqual(["p3"]);
    // A reading that fails in between changes nothing.
    expect(newSince(seen, null)).toBe(seen);
    expect(newSince(seen, [old!, older!, fresh!, last!])?.fresh).toEqual(["p4"]);
  });

  it("each new paper's line says in words what it is, and the amount", () => {
    const lines = [
      paper(),
      paper({ paymentId: "p2", paymentKind: "deposit_out", kind: "DR", amount: 300_000, paper: { id: "d2", code: "DR-2026-00001", canceled: false } }),
      paper({ paymentId: "p3", state: "missing", paper: null, amount: 20_000 }),
    ];
    const html = draw(<NewPaperLines slug="bsr" currency="THB" papers={lines} />);
    expect(html).not.toContain("sr-only");
    const said = text(html);
    expect(said).toMatch(/^Tax invoice \/ Receipt .?1,500\.00 TI-2026-00042/);
    expect(said).toMatch(/Deposit return slip .{0,2}3,000\.00 DR-2026-00001/);
    expect(said).toMatch(/Tax invoice \/ Receipt .?200\.00 Paper missing/);
    expect(text(draw(<NewPaperLines slug="bsr" currency="THB" papers={lines} />, "th"))).toContain(th.Papers.kind.DR);
  });

  it("unread papers: says nothing that reads as paid in full", () => {
    const html = draw(<PapersOnTop slug="bsr" currency="THB" papers={{ kind: "failed" }} />);
    expect(text(html)).toBe("The papers of this order can't be shown right now. The payments shown below are right.");
    expect(th.Papers.unread).not.toContain("ครบ");
  });
});
