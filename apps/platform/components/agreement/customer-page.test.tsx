/** The customer's page as it is drawn: its language, its figures, and what it never shows. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { annaDetails, offerFixture, SHOP_NOW } from "@/lib/agreement/fixtures";
import type { Language } from "@/lib/agreement/form";
import type { Offer } from "@/lib/agreement/offer";
import { words } from "@/lib/agreement/words/v2";
import { countryChoices } from "@/lib/customer-choices";
import { CustomerPage } from "./customer-page";
import { Ending } from "./staff-wrapper";

/** On a device set to the other language than the terms. */
function draw(language: Language, change: (offer: Offer) => void = () => {}) {
  const offer = offerFixture();
  offer.terms.language = language;
  change(offer);
  const device = language === "en" ? "th" : "en";
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={device} timeZone="America/New_York" messages={device === "th" ? th : en}>
      <CustomerPage
        offer={offer}
        customer={annaDetails}
        countries={{ en: countryChoices("en", ""), th: countryChoices("th", "") }}
        messages={{ en: en.AgreementPage, th: th.AgreementPage }}
        nowIso={SHOP_NOW}
        onSign={async () => ({ kind: "unknown" })}
        ending={() => null}
        signInAgain={null}
      />
    </NextIntlClientProvider>,
  );
}
/** What a person reads, and what a screen reader says. */
const readable = (html: string) =>
  [html.replace(/<[^>]+>/g, "\n"), ...[...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1])].join("\n");
const decoded = (html: string) => html.replaceAll("&#x27;", "'").replaceAll("&amp;", "&");

describe("the language of the terms, whatever the device's", () => {
  it("English terms on a Thai device: no Thai letter but the other language's button and the plate", () => {
    const html = readable(draw("en"));
    const thai = [...new Set(html.match(/[\u0E00-\u0E7F][\u0E00-\u0E7F ]*/g))].map((t) => t.trim());
    expect(thai.sort()).toEqual(["กก", "ไทย"].sort());
    for (const text of ["25 December 2026", "Sweden", "Your details", "Tap to sign", "Tell the staff"]) expect(html).toContain(text);
  });
  it("Thai terms on an English device: every word of ours is Thai", () => {
    const html = draw("th");
    const shop = ["English", "Island Bikes Co., Ltd.", "Island Bikes", "1 Beach Road\nKoh Tao", "Honda Click", "Main shop", "Beach Hotel\nRoom 12", "Anna Berg"];
    let left = decoded(readable(html));
    for (const text of shop) left = left.replaceAll(text, "");
    expect(left.replace(/×|Helmet/g, "")).not.toMatch(/[A-Za-z]{2,}/);
    for (const text of ["25 ธันวาคม 2569", "สวีเดน", "แตะเพื่อเซ็นชื่อ"]) expect(left).toContain(text);
    expect(html).toContain('<div lang="th"');
  });
});

describe("what stands on it", () => {
  it("the shop, the order, the bike with its plate and the shop's times", () => {
    const html = readable(draw("en"));
    for (const text of ["Island Bikes Co., Ltd.", "Koh Tao", "Order 1042", "1กก 1234", "25 December 2026, 10:00", "28 December 2026, 10:00"])
      expect(html).toContain(text);
  });
  it("a helmet stands under 'Also with this booking' and is no second vehicle", () => {
    const html = draw("en");
    expect(html.indexOf("2 × Helmet")).toBeGreaterThan(html.indexOf(">Also with this booking<"));
    expect(html.match(/data-testid="agreement-bike"/g)).toHaveLength(1);
    expect(html).not.toContain("cover-vehicles");
  });
  it("two bikes: one answer for both, said", () => {
    const html = draw("en", (offer) => offer.order.bikes.push({ ...offer.order.bikes[0]!, rental_id: "x" }));
    expect(decoded(html)).toContain(words.en.coverVehicles.replace("{count}", "2"));
  });
  it("the total is said to hold whatever the answer; cover on the order asks nothing", () => {
    expect(decoded(draw("en"))).toContain(words.en.answerTotal);
    const html = decoded(draw("en", (offer) => (offer.order.cover = true)));
    expect(html).toContain(words.en.coverOnOrder);
    expect(html).not.toContain(words.en.answerTotal);
    expect(html).not.toContain('type="radio"');
  });
  it("VAT on top only when there is any; what a shop hasn't written isn't there", () => {
    expect(readable(draw("en"))).not.toMatch(/^VAT$/m);
    expect(readable(draw("en", (offer) => (offer.order.vat_on_top = 6300)))).toMatch(/^VAT$/m);
    const html = readable(draw("en", (offer) => (offer.terms.texts = { en: { terms: "x", ticks: [], question: null, notice: null } })));
    for (const text of ["Privacy notice", "Please confirm", "Please choose", "ไทย"]) expect(html).not.toContain(text);
  });
  it("the address asks where the customer is staying", () => {
    expect(readable(draw("en"))).toContain("Where you are staying (hotel or address)");
    expect(readable(draw("en"))).not.toContain("Local address");
  });
  it("nothing chosen in advance, no link, no suggestions of the last customer", () => {
    const html = draw("en");
    expect(html).not.toMatch(/<a[\s>]/);
    expect(html).not.toContain('checked=""');
    expect(html.match(/<(input|textarea|select)(?![^>]*type="(radio|checkbox)")[^>]*>/g)).toHaveLength(5);
    expect(html.match(/<(input|textarea|select)[^>]*autoComplete="off"/gi)).toHaveLength(5);
  });
});

it("the end holds no detail and no link", () => {
  for (const [end, text] of [
    ["signed", "Thank you. Please give the device back."],
    ["order_changed", "Something on this booking was changed. Please give the device back."],
    ["hold_expired", "Staff: the hold on this order has run out. Reserve the order again, then give the agreement again."],
    ["key_used", "Something was signed already. Please give the device to the staff."],
  ] as const) {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en}>
        <Ending end={end} to="/shop/orders/1" />
      </NextIntlClientProvider>,
    );
    expect(html).toContain(text);
    expect(html).toContain("Staff: continue");
    expect(html).not.toMatch(/<a[\s>]|Anna|\/shop/);
  }
});
