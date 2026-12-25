/** The free count in words (one-order-page.md, part C), rendered to HTML. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { LineFree, Reason } from "@/lib/free-count";
import { FreeNumber, LineCount } from "./line-count";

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
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const count = (over: Partial<LineFree> = {}): LineFree => ({
  free: 2,
  short: 0,
  own: false,
  taken: false,
  reasons: [],
  ...over,
});
const order = (over: Partial<Extract<Reason, { kind: "order" }>> = {}): Reason => ({
  kind: "order",
  orderId: "o1",
  number: 1038,
  until: "2026-12-22T11:00:00.000Z",
  late: false,
  waiting: false,
  several: false,
  ...over,
});
const say = (over: Partial<LineFree>, locale: "en" | "th" = "en") =>
  text(render(<LineCount count={count(over)} timeZone="Asia/Bangkok" />, locale));

describe("a line's count", () => {
  it("free: the number, green", () => {
    const html = render(<LineCount count={count()} timeZone="Asia/Bangkok" />);
    expect(text(html)).toBe("2 free");
    expect(html).toContain("text-leaf");
  });
  it("none free: red, and who has it until when by the shop's clock", () => {
    const html = render(
      <LineCount count={count({ free: 0, short: 1, reasons: [order()] })} timeZone="Asia/Bangkok" />,
    );
    expect(text(html)).toBe("None free for these dates. #1038 has it until Tue, Dec 22, 18:00.");
    expect(html).toContain("text-destructive");
  });
  it("without the right to see the order: no number", () => {
    expect(say({ free: 0, short: 1, reasons: [order({ number: null })] })).toBe(
      "None free for these dates. Another order has it until Tue, Dec 22, 18:00.",
    );
  });
  it("some free, not enough", () => {
    expect(say({ free: 1, short: 2 })).toBe("Only 1 free for these dates.");
  });
  it("several away, one late, one waiting", () => {
    expect(say({ free: 0, short: 1, reasons: [order({ several: true })] })).toContain(
      "The first one is with #1038 until Tue, Dec 22, 18:00.",
    );
    expect(say({ free: 0, short: 1, reasons: [order({ late: true })] })).toContain(
      "#1038 has it and is late: it was due back Tue, Dec 22, 18:00.",
    );
    expect(say({ free: 0, short: 1, reasons: [order({ waiting: true })] })).toContain(
      "#1038 is still waiting for one.",
    );
  });
  it("a hold: until it runs out, by the time alone on the same day; several: the first one", () => {
    const hold = { until: "2026-12-20T08:40:00.000Z", asOf: "2026-12-20T07:50:00.000Z" };
    const held = (over: object = {}) => order({ number: 12, until: hold.until, hold, ...over });
    expect(say({ free: 0, short: 1, reasons: [held()] })).toBe(
      "None free for these dates. #12 holds it until 15:40.",
    );
    expect(say({ free: 0, short: 1, reasons: [held({ several: true })] })).toContain(
      "#12 holds the first one until 15:40.",
    );
    // Asked before midnight, over after it: the day is said too.
    expect(
      say({ free: 0, short: 1, reasons: [held({ hold: { ...hold, asOf: "2026-12-19T16:50:00.000Z" } })] }),
    ).toContain("#12 holds it until Sun, Dec 20, 15:40.");
    expect(say({ free: 0, short: 1, reasons: [held()] }, "th")).toMatch(/#12 .*[ก-๙].*15:40/);
  });
  it("kept for the time between two rentals", () => {
    expect(say({ free: 3, short: 1, taken: true, reasons: [order({ between: "after" })] })).toBe(
      "This vehicle isn't free for these dates. With the time between rentals, #1038 keeps it until Tue, Dec 22, 18:00.",
    );
    expect(say({ free: 3, short: 1, taken: true, reasons: [order({ between: "before" })] })).toContain(
      "With the time between rentals, #1038 needs it back by Tue, Dec 22, 18:00.",
    );
    for (const between of ["after", "before"] as const)
      expect(say({ free: 0, short: 1, reasons: [order({ between })] }, "th")).toMatch(/[ก-๙].*#1038/);
  });
  it("in repair, with and without an end", () => {
    const repair = (over: object): Reason => ({
      kind: "repair",
      plate: "1กข 1234",
      until: null,
      count: 1,
      ...over,
    });
    expect(say({ free: 0, short: 1, reasons: [repair({})] })).toContain("1กข 1234 is in repair.");
    expect(
      say({ free: 0, short: 1, reasons: [repair({ until: "2026-12-22T11:00:00.000Z" })] }),
    ).toContain("1กข 1234 is in repair until Tue, Dec 22, 18:00.");
    expect(say({ free: 0, short: 1, reasons: [repair({ count: 3 })] })).toContain("3 are in repair.");
    expect(say({ free: 0, short: 1, reasons: [repair({ plate: null })] })).toContain(
      "One is in repair.",
    );
  });
  it("the bike chosen is taken; or is on the order twice", () => {
    expect(say({ free: 3, short: 1, taken: true, reasons: [order()] })).toBe(
      "This vehicle isn't free for these dates. #1038 has it until Tue, Dec 22, 18:00.",
    );
    expect(say({ free: 3, short: 1, taken: true, own: true })).toBe(
      "This vehicle is already on this order for these dates.",
    );
  });
  it("the order's own lines took the last one", () => {
    expect(say({ free: 0, short: 1, own: true })).toBe(
      "None free for these dates. The last one is on another line of this order.",
    );
  });
  it("a service, or not counted: nothing", () => {
    expect(say({ free: null })).toBe("");
    expect(render(<LineCount count={null} timeZone="UTC" />)).toBe("");
  });
  it("an old answer is dimmed while the next is read", () => {
    expect(render(<LineCount count={count()} timeZone="UTC" old />)).toContain("opacity-60");
  });
  it("Thai", () => {
    expect(say({}, "th")).toBe("ว่าง 2");
    for (const reasons of [[order()], [order({ late: true })], [order({ waiting: true })], [order({ several: true })], [order({ number: null })]])
      expect(say({ free: 0, short: 1, reasons }, "th")).toMatch(/[ก-๙].*[ก-๙]/);
  });
});

describe("the search's count", () => {
  it("green when free, red at none, plain for a service, nothing before the answer", () => {
    expect(render(<FreeNumber count={2} />)).toMatch(/text-leaf.*2 free/);
    expect(render(<FreeNumber count={0} />)).toMatch(/text-destructive.*0 free/);
    expect(text(render(<FreeNumber count={null} />))).toBe("Service");
    expect(render(<FreeNumber count={undefined} />)).toBe("");
  });
});
