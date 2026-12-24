import { currencyExponent } from "@mango/core/currency";
import { expect, it } from "vitest";
import { currencyDecimals } from "./decimals";

it("every currency has the decimals the platform counts its amounts with", () => {
  const all = Intl.supportedValuesOf("currency");
  expect(all.length).toBeGreaterThan(150);
  expect(all.map((c) => `${c} ${currencyDecimals(c)}`)).toEqual(
    all.map((c) => `${c} ${currencyExponent(c)}`),
  );
});
