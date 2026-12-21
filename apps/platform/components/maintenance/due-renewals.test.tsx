/**
 * Fleet care 3: the Maintenance tab's due list replaces "arrives in a later
 * update" with the renewals due or expired across the fleet, each linking to
 * its vehicle. Rendered to HTML as order-page.test.tsx does.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { DueRenewals } from "./due-renewals";

const today = { year: 2026, month: 12, day: 21 };

const items = [
  {
    id: "r1",
    unit_id: "u1",
    plate: "1กข 4822",
    kind: "compulsory_insurance" as const,
    expires_at: "2026-12-18",
  },
  {
    id: "r2",
    unit_id: "u2",
    plate: null,
    kind: "road_tax" as const,
    expires_at: "2026-12-30",
  },
];

function render(list: typeof items, locale: "en" | "th" = "en") {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <DueRenewals slug="bsr" today={today} items={list} />
    </NextIntlClientProvider>,
  );
}

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("DueRenewals", () => {
  it("lists each renewal under its vehicle, linked, in the order given", () => {
    const html = render(items);
    expect(html).toContain('href="/bsr/fleet/units/u1"');
    expect(html).toContain('href="/bsr/fleet/units/u2"');
    expect(html.indexOf("/units/u1")).toBeLessThan(html.indexOf("/units/u2"));
    const words = text(html);
    expect(words).toContain("1กข 4822");
    expect(words).toContain("Insurance (compulsory)");
    expect(words).toContain("Expired 3 days ago");
    expect(words).toContain("Road tax");
    expect(words).toContain("Expires in 9 days");
  });

  it("says nothing is due when the list is empty", () => {
    const html = render([]);
    expect(html).not.toContain("<li");
    expect(text(html)).toContain("Nothing due.");
  });

  it("renders in Thai", () => {
    const words = text(render(items, "th"));
    expect(words).toContain("ภาษีรถ");
    expect(words).toContain("หมดอายุมาแล้ว 3 วัน");
    expect(words).toContain("หมดอายุในอีก 9 วัน");
  });
});
