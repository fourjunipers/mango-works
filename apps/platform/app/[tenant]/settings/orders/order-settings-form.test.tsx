/**
 * Settings › Orders' form, rendered to HTML (no DOM test setup in
 * apps/platform: react-dom/server, as components/order/order-page.test.tsx).
 *
 * Charge rules CR4: the grace moved to Settings › Pricing and tax's Charge
 * rules card; Settings › Orders has the Moto Mangos no-show wait instead.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import { defaultOrderSettings } from "@/lib/order-settings";

// ActionForm is replaced by a stub that keeps its props, so the question the
// form asks before a save (confirmIf) can be read without a DOM.
const asked: { confirmIf?: (data: FormData) => string | undefined }[] = [];
vi.mock("@/components/action-form", async (original) => ({
  ...(await original<typeof import("@/components/action-form")>()),
  ActionForm: (props: {
    confirmIf?: (data: FormData) => string | undefined;
    children: React.ReactNode;
  }) => {
    asked.push({ confirmIf: props.confirmIf });
    return <form>{props.children}</form>;
  },
}));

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
        currency="THB"
        firstSave={false}
        settings={{
          ...defaultOrderSettings,
          late_return_grace_minutes: graceMinutes,
        }}
      />
    </NextIntlClientProvider>,
  );
}

describe("Settings › Orders from charge rules CR4", () => {
  it("has no grace box (it moved to the Charge rules card), so the form sends no grace", () => {
    for (const grace of [0, 30]) {
      const html = render(grace);
      expect(html).not.toContain('name="late_return_grace_minutes"');
      expect(html).not.toContain(en.Settings.pricing.chargeRules.grace);
    }
  });
  it("still has the other order settings", () => {
    const html = render(0);
    for (const name of [
      "time_step_minutes",
      "overdue_alert_days",
      "archive_after_days",
      "swap_default",
      "no_show_wait_minutes",
    ])
      expect(html).toContain(`name="${name}"`);
  });
  it("shows the Moto Mangos no-show wait as its own setting", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <OrderSettingsForm slug="s" currency="THB" firstSave={false} settings={{ ...defaultOrderSettings, no_show_wait_minutes: 45 }} />
      </NextIntlClientProvider>,
    );
    expect(html).toContain('name="no_show_wait_minutes"');
    expect(html).toContain('value="45"');
    expect(html).toContain("Wait before a Moto Mangos no-show (minutes)");
  });
});

describe("Settings � Orders first save (issue 164)", () => {
  function ask(firstSave: boolean) {
    asked.length = 0;
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <OrderSettingsForm
          slug="s"
          currency="THB"
          firstSave={firstSave}
          settings={defaultOrderSettings}
        />
      </NextIntlClientProvider>,
    );
    return asked[0].confirmIf?.(new FormData());
  }
  it("asks the currency question before a first save, so declining sends nothing", () => {
    expect(ask(true)).toBe(
      "Saving fixes the shop's currency as THB, and it can't be changed after that. Save?",
    );
  });
  it("asks nothing once the shop's currency is fixed", () => {
    expect(ask(false)).toBeUndefined();
  });
});
