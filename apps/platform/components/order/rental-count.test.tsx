/** A saved order's counts under its rentals (one-order-page.md, part C). */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { SavedCount } from "@/lib/saved-counts-data";
import { DraftNote, RentalCounts } from "./rental-count";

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
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
const one = (over: Partial<SavedCount> = {}): SavedCount => ({
  rentalId: "r1",
  under: "r1",
  name: null,
  vehicle: true,
  waiting: 0,
  line: { free: 2, short: 0, own: false, taken: false, reasons: [] },
  ...over,
});
const none = {
  free: 0,
  short: 1,
  own: false,
  taken: false,
  reasons: [
    {
      kind: "order" as const,
      orderId: "o1",
      number: 1038,
      until: "2026-12-22T11:00:00.000Z",
      late: false,
      waiting: false,
      several: false,
    },
  ],
};
const say = (counts: SavedCount[], locale: "en" | "th" = "en") =>
  text(render(<RentalCounts counts={counts} rentalId="r1" timeZone="Asia/Bangkok" />, locale));

describe("a draft", () => {
  it("one line: it holds nothing", () => {
    expect(text(render(<DraftNote />))).toBe(
      "This draft holds no vehicle: others can still book it. Each line says how many are free now.",
    );
    expect(render(<DraftNote />, "th")).toMatch(/[ก-๙]/);
  });
  it("the count under its rental, an extra by its name, another rental's not here", () => {
    expect(
      say([
        one(),
        one({ rentalId: "r2", name: "Helmet", vehicle: false, line: none }),
        one({ rentalId: "r9", under: "r9", name: null }),
      ]),
    ).toBe("2 free Helmet: None free for these dates. #1038 has it until Tue, Dec 22, 18:00.");
  });
  it("nothing to say (a service, not counted): nothing", () => {
    expect(say([one({ line: null })])).toBe("");
    expect(say([one({ line: { ...none, free: null, short: 0 } })])).toBe("");
  });
});

describe("saved short: the red line stays until a vehicle is set", () => {
  it("none free: how many are missing, and who has it", () => {
    const html = render(
      <RentalCounts counts={[one({ waiting: 1, line: none })]} rentalId="r1" timeZone="Asia/Bangkok" />,
    );
    expect(text(html)).toBe(
      "Still 1 short. None free for these dates. #1038 has it until Tue, Dec 22, 18:00.",
    );
    expect(html).toContain("text-destructive");
    expect(html).not.toContain("text-leaf");
  });
  it("one came free: still red, and how to set it", () => {
    const free = { ...none, free: 1, short: 0, reasons: [] };
    expect(say([one({ waiting: 1, line: free })])).toBe(
      'Still 1 short. 1 free now: set it with "Assign a bike".',
    );
    expect(say([one({ waiting: 2, vehicle: false, name: "Helmet", line: free })])).toBe(
      "Helmet: Still 2 short. 1 free now.",
    );
  });
  it("the count couldn't be read: the red line is there all the same", () => {
    expect(say([one({ waiting: 1, line: null })])).toBe("Still 1 short.");
    expect(say([one({ waiting: 1, line: null })], "th")).toMatch(/[ก-๙]/);
  });
});
