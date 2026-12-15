/**
 * Issue 163 (b): the Return dialog says the late charge includes the
 * booking's discount (OrderChanges.return.discountKept, decision B), from the
 * percent the late-charge preview carries (LatePreview.discountBp). Words
 * only: the amount is the preview's, unchanged.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { LateDiscountWords } from "./late-discount-words";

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

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

describe("the Return dialog's discount line (issue 163)", () => {
  it("10% off: says the booking's discount is included, as on an extension", () => {
    expect(text(render(<LateDiscountWords percentBp={1000} />))).toBe(
      "Includes the booking’s discount (10% off), as on an extension",
    );
  });

  it("in Thai, the wording proposed for Korn's review", () => {
    expect(text(render(<LateDiscountWords percentBp={1000} />, "th"))).toBe(
      "รวมส่วนลดของการจองแล้ว (ลด 10%) เหมือนการต่อเวลาเช่า",
    );
  });

  it("a part percent keeps up to two decimals (12.5%, 33.33%)", () => {
    expect(text(render(<LateDiscountWords percentBp={1250} />))).toContain("(12.5% off)");
    expect(text(render(<LateDiscountWords percentBp={3333} />))).toContain("(33.33% off)");
  });

  it("no percent, or 0: no line", () => {
    expect(render(<LateDiscountWords percentBp={undefined} />)).toBe("");
    expect(render(<LateDiscountWords percentBp={0} />)).toBe("");
  });
});
