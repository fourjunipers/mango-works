/**
 * What the pilot switch (lib/pilot-hide.ts) hides in the staff screens, each
 * with the switch on and off. apps/platform has no DOM test setup, so the
 * components are rendered to HTML (react-dom/server) and the server pages,
 * which need a database, are held to their source, as
 * tests/settings-access.test.ts does.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import { settingsSectionsFor } from "@/lib/settings-access";
import { manageTabsFor } from "@/lib/product-tabs";
import { NewOrderCouponCard } from "@/app/[tenant]/new-order/coupon-card";
import { PriceCheckCoupon } from "@/app/[tenant]/products/check-price-coupon";

afterEach(() => vi.unstubAllEnvs());

const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );

const source = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

describe("Settings menu", () => {
  it("shows Coupons and Booking rules to an owner with the switch off", () => {
    const sections = settingsSectionsFor("owner");
    expect(sections).toContain("coupons");
    expect(sections).toContain("bookingRules");
  });

  it("hides Coupons when coupons is listed, and nothing else", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "coupons");
    const sections = settingsSectionsFor("manager");
    expect(sections).not.toContain("coupons");
    expect(sections).toContain("bookingRules");
    expect(sections).toContain("pricing");
  });

  it("hides Booking rules when booking-rules is listed, and nothing else", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "booking-rules");
    const sections = settingsSectionsFor("owner");
    expect(sections).not.toContain("bookingRules");
    expect(sections).toContain("coupons");
  });

  it("leaves staff their Extras and the moto-mangos word changes nothing here", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "coupons,booking-rules,moto-mangos");
    expect(settingsSectionsFor("staff")).toEqual(["extras"]);
    expect(settingsSectionsFor("owner")).toEqual([
      "shop",
      "pricing",
      "seasons",
      "priceLists",
      "extras",
      "onlineBooking",
      "orders",
      "agreement",
      "papers",
      "fleetCare",
    ]);
  });
});

describe("Settings pages answer not found", () => {
  const pages: [string, string][] = [
    ["coupons", "app/[tenant]/settings/coupons/page.tsx"],
    ["coupons", "app/[tenant]/settings/coupons/new/page.tsx"],
    ["coupons", "app/[tenant]/settings/coupons/[id]/page.tsx"],
    ["booking-rules", "app/[tenant]/settings/booking-rules/page.tsx"],
  ];
  for (const [word, path] of pages) {
    it(`${path}: pilotNotFound("${word}") right after requireArea`, () => {
      const text = source(path);
      const check = text.indexOf('await requireArea(slug, "settings")');
      const hide = text.indexOf(`pilotNotFound("${word}")`);
      expect(check).toBeGreaterThan(0);
      expect(hide).toBeGreaterThan(check);
    });
  }
});

describe("Product tabs", () => {
  it("a motorbike has the Moto Mangos tab with the switch off", () => {
    expect(manageTabsFor(true)).toContain("moto-mangos");
    expect(manageTabsFor(false)).not.toContain("moto-mangos");
  });

  it("moto-mangos takes the tab away and leaves the others in order", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "moto-mangos");
    expect(manageTabsFor(true)).toEqual([
      "details",
      "units",
      "pricing",
      "extras",
      "service",
      "history",
    ]);
  });

  it("other words leave the tab", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "coupons,booking-rules");
    expect(manageTabsFor(true)).toContain("moto-mangos");
  });
});

describe("New order: the Coupon card", () => {
  const card = (
    <NewOrderCouponCard
      value=""
      onChange={() => {}}
      outcome={{ applied: true, amountText: "฿50" }}
    />
  );

  it("shows with the switch off", () => {
    const html = render(card);
    expect(html).toContain('id="new-coupon"');
    expect(html).toContain(en.NewOrderForm.couponTitle);
  });

  it("is gone with coupons listed", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "coupons");
    expect(render(card)).toBe("");
  });

  it("stays with only another word listed", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "moto-mangos");
    expect(render(card)).toContain('id="new-coupon"');
  });

  it("the form sends no code when the card is hidden", () => {
    const form = source("app/[tenant]/new-order/new-order-form.tsx");
    expect(form).toContain('isPilotHidden("coupons")');
    expect(form).toMatch(/couponCode: [^\n]*isPilotHidden\("coupons"\)/);
  });
});

describe("Price check: the coupon code", () => {
  const field = (
    <PriceCheckCoupon
      code=""
      onCode={() => {}}
      onApply={() => {}}
      looking={false}
      applied={false}
      onRemove={() => {}}
    />
  );

  it("shows the input and Apply with the switch off", () => {
    const html = render(field);
    expect(html).toContain('id="check-coupon"');
    expect(html).toContain(en.Pricing.check.couponApply);
  });

  it("is gone with coupons listed", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "coupons");
    expect(render(field)).toBe("");
  });

  it("the Price check's coupon note follows the same word", () => {
    const text = source("app/[tenant]/products/check-price.tsx");
    expect(text).toContain('isPilotHidden("coupons")');
  });
});

describe("Order page: Change coupon", () => {
  it("the header menu, the click and the dialog follow the same word", () => {
    expect(source("components/order/order-header.tsx")).toContain(
      "withoutHiddenMore(",
    );
    expect(source("app/[tenant]/orders/[id]/order-page-client.tsx")).toMatch(
      /case "coupon":\s*\n\s*if \(isPilotHidden\("coupons"\)\) return;/,
    );
    expect(source("components/order/change-dialogs.tsx")).toContain(
      'kind === "coupon" && !isPilotHidden("coupons")',
    );
  });
});
