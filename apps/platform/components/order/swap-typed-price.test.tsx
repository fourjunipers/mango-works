/**
 * The swap window's line about a price typed by staff that ends with the old
 * bike (one-order-page plan, 14.9): a swap to another model takes the new
 * bike's list price, and the window says in one line what is not carried.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { SwapTypedPrice } from "./swap-typed-price";

const money = (minor: number) => `฿${(minor / 100).toLocaleString("en-US")}`;

function text(node: ReactNode, locale: "en" | "th" = "en") {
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
  )
    .replace(/<[^>]+>/g, "")
    .trim();
}

const both = {
  from: { name: "Honda Click", price: { each: 22_000, per: "day" as const } },
  to: { name: "Honda CB500X", price: { each: 110_000, per: "day" as const } },
};

describe("the typed price a swap leaves behind", () => {
  it("names both bikes and both prices", () => {
    expect(text(<SwapTypedPrice dropped={both} option="remainder" money={money} />)).toBe(
      "The price typed for the Honda Click, ฿220 a day, is not carried. Honda CB500X: list price ฿1,100 a day.",
    );
  });

  it("a price that can't be told per day is left out, the sentence stays", () => {
    expect(
      text(
        <SwapTypedPrice
          dropped={{ from: { ...both.from, price: null }, to: { ...both.to, price: null } }}
          option="prorated"
          money={money}
        />,
      ),
    ).toBe("The price typed for the Honda Click is not carried. The Honda CB500X takes its list price.");
  });

  it.each(["no_charge", "manual"] as const)("%s: the list price isn't charged, so it isn't named", (option) => {
    expect(text(<SwapTypedPrice dropped={both} option={option} money={money} />)).toBe(
      "The price typed for the Honda Click, ฿220 a day, is not carried.",
    );
    expect(text(<SwapTypedPrice dropped={both} option={option} money={money} />, "th")).not.toContain("Honda CB500X");
  });

  it("nothing typed: no line", () => {
    expect(text(<SwapTypedPrice dropped={undefined} option="remainder" money={money} />)).toBe("");
  });

  it("in Thai, with the same names and amounts", () => {
    const words = text(<SwapTypedPrice dropped={both} option="remainder" money={money} />, "th");
    for (const part of ["Honda Click", "฿220", "Honda CB500X", "฿1,100"]) expect(words).toContain(part);
  });
});
