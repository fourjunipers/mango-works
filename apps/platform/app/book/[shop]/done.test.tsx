/** The sums of the booking page's screens 2 and 3, rendered to HTML in English and Thai. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import th from "../../../messages/th.json";
import { pageMoney } from "@/lib/booking-page-words";
import { Done, Sums } from "./done";

const WITH = { total: "160000", deposit: "200000", bring: "360000" };
const WITHOUT = { total: "160000", deposit: "0", bring: "160000" };
const PLACE = { address: null, maps_url: null, phone: null, whatsapp: null };

/** Each line of the sums as [words, amount]. */
function lines(node: ReactNode, locale: "en" | "th" = "en") {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC" onError={(error) => { throw error; }}>
      {node}
    </NextIntlClientProvider>,
  );
  return [...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map((m) => [m[1], m[2]!.replace(/[^\d,]/g, "")]);
}
const money = (minor: string) => pageMoney(minor, "THB", "en");
const done = (sums: typeof WITH) => (
  <Done
    booked={{ code: "K7M2QX", bike: "Click 125", bikes: 1, from: "2027-01-14T10:00", to: "2027-01-15T10:00", ...sums }}
    currency="THB"
    place={PLACE}
  />
);

describe("the sums, in Mark's words", () => {
  const three = [["Total", "1,600"], ["Deposit, given back at return", "2,000"], ["Due at pickup", "3,600"]];
  it("with a deposit: total, deposit, due at pickup, on both screens", () => {
    expect(lines(<Sums sums={WITH} money={money} />)).toEqual(three);
    expect(lines(done(WITH))).toEqual(three);
  });
  it("without a deposit: only the total, on both screens", () => {
    expect(lines(<Sums sums={WITHOUT} money={money} />)).toEqual([["Total", "1,600"]]);
    expect(lines(done(WITHOUT))).toEqual([["Total", "1,600"]]);
  });
  it("in Thai", () => {
    expect(lines(<Sums sums={WITH} money={money} />, "th").map(([words]) => words)).toEqual([
      "รวมทั้งหมด", "เงินมัดจำ ได้คืนเมื่อคืนรถ", "ยอดที่ต้องจ่ายตอนรับรถ",
    ]);
  });
});
