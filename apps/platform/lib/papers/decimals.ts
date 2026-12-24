/**
 * How many decimals a currency's amounts have. **The platform's own list**
 * (currencyExponent() in @mango/core/currency), written down here because
 * that one asks Node's language tables, which change with its version, and a
 * paper must still draw years later. decimals.test.ts holds the two equal.
 */
const NONE =
  "AFN ALL BIF CLP COP DJF GNF HUF IDR IQD IRR ISK JPY KMF KPW KRW LAK LBP MGA MMK PKR PYG RWF SLL SOS SYP UGX VND VUV XAF XOF XPF YER";
const THREE = "BHD JOD KWD LYD OMR TND";

export const currencyDecimals = (currency: string): number =>
  NONE.split(" ").includes(currency)
    ? 0
    : THREE.split(" ").includes(currency)
      ? 3
      : 2;
