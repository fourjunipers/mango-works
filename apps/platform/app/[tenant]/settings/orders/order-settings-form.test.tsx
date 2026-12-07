/**
 * Settings › Orders' form, rendered to HTML (no DOM test setup in
 * apps/platform: react-dom/server, as components/order/order-page.test.tsx).
 *
 * Charge rules CR2, review B1: the grace box is hidden until CR4's settings
 * card. Any grace above 0 makes the shop's charge rules non-default, and
 * until CR3 sends the rules with each charge, store_charges() refuses every
 * priced charge on such a shop (charge_rules_changed).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import { defaultOrderSettings } from "@/lib/order-settings";

vi.mock("./actions", () => ({
  saveOrderSettingsAction: async () => ({}),
  saveStaffPermissionsAction: async () => ({}),
}));

const { OrderSettingsForm } = await import("./order-settings-form");

function render(graceMinutes: number) {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={en}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <OrderSettingsForm
        slug="s"
        settings={{
          ...defaultOrderSettings,
          late_return_grace_minutes: graceMinutes,
        }}
      />
    </NextIntlClientProvider>,
  );
}

describe("Settings › Orders until charge rules CR4", () => {
  it("has no grace box, so the form sends no grace", () => {
    for (const grace of [0, 30]) {
      const html = render(grace);
      expect(html).not.toContain('name="late_return_grace_minutes"');
      expect(html).not.toContain(en.Settings.orders.times.grace);
    }
  });
  it("still has the other order settings", () => {
    const html = render(0);
    for (const name of [
      "time_step_minutes",
      "overdue_alert_days",
      "archive_after_days",
      "swap_default",
    ])
      expect(html).toContain(`name="${name}"`);
  });
});
