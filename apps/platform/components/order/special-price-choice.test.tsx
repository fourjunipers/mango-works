/**
 * What happens to a rental's own price when it gets shorter (Return early,
 * Change dates). A price above the list says "over", and "keep" stands first
 * and is chosen (one-order-page plan, 14.3, rows 18 and 20).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { defaultSpecial, SpecialPriceChoice } from "./change-dialogs";
import { orderFormat } from "./format";

function radios(percentBp: number, mayChangePrice = true, locale: "en" | "th" = "en") {
  const special = { rentalId: "r", amount: percentBp < 0 ? 150_000 : 110_000, days: 5, percentBp };
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      <SpecialPriceChoice
        special={special}
        value={defaultSpecial(special)}
        onChange={() => {}}
        mayChangePrice={mayChangePrice}
        f={orderFormat(locale, "THB", "Asia/Bangkok")}
        currency="THB"
      />
    </NextIntlClientProvider>,
  );
  return {
    html,
    labels: [...html.matchAll(/<label[^>]*>(.*?)<\/label>/g)].map((m) => ({
      text: m[1].replace(/<[^>]+>/g, ""),
      checked: m[1].includes("checked"),
    })),
  };
}

describe("a shorter rental with a price of its own", () => {
  it("20% over the list: keep stands first and is chosen", () => {
    const { html, labels } = radios(-2_000);
    expect(html).toMatch(/price above the list \(.*1,500.* for 5 days, 20% over\)/);
    expect(labels).toEqual([
      { text: "Keep this price (the same % over) for the days used", checked: true },
      { text: "Recalculate at the standard price for the days used", checked: false },
      { text: "Set a new price", checked: false },
    ]);
    expect(radios(-2_000, false).labels.map((l) => l.checked)).toEqual([true, false]);
  });

  it("12% under it: as before, the standard price first and chosen", () => {
    const { html, labels } = radios(1_200);
    expect(html).toContain("special price");
    expect(labels.map((l) => [l.text.split(" ")[0], l.checked])).toEqual([
      ["Recalculate", true],
      ["Keep", false],
      ["Set", false],
    ]);
  });

  it("in Thai too", () => {
    expect(radios(-2_000, true, "th").html).toContain("สูงกว่า 20%");
  });
});
