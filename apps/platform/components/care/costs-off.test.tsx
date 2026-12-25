// A shop that doesn't track costs (every shop, until it is switched on in the
// database): no form and no card names one. The whole screens are gone through
// in a browser: e2e-built/costs-off.spec.ts.
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { mayRenewalCost } from "@/lib/care-permissions";
import { roles } from "@/lib/roles";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import FleetCareSettingsPage from "@/app/[tenant]/settings/fleet-care/page";
import { RenewalForm } from "@/app/[tenant]/fleet/unit-forms";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { default: messages } = await import("@/messages/en.json");
  return {
    getLocale: async () => "en",
    getTranslations: async (namespace: "FleetCare") =>
      createTranslator({ locale: "en", messages, namespace }),
  };
});
vi.mock("@/lib/access", () => ({
  requireArea: async () => ({
    membership: { tenant: { id: "t", distanceUnit: "km" }, role: "owner" },
  }),
}));
vi.mock("@/lib/care-data", () => ({
  getServiceTasks: async () => [],
  getWarnings: async () => ({ service_warn_km: 300, service_warn_days: 7 }),
}));
vi.mock("@/lib/job-data", () => ({
  getJobCostSettings: async () => ({ track: false, staff: false }),
}));
vi.mock("@/app/[tenant]/settings/fleet-care/actions", () => {
  const action = async () => ({});
  return new Proxy({}, { has: () => true, get: (_, name) => (name === "then" ? undefined : action) });
});
vi.mock("@/app/[tenant]/fleet/actions", () => {
  const action = async () => ({});
  return {
    addDowntime: action,
    addRenewal: action,
    deleteRenewal: action,
    endDowntime: action,
    saveFinancials: action,
    saveUnit: action,
    setUnitStatus: action,
    updateOdometer: action,
  };
});

const COST = /cost|ค่าใช้จ่าย/i;
const html = (node: React.ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );

describe("costs switched off", () => {
  it("a renewal's cost is for owners and managers, and only while the shop tracks costs", () => {
    const who = (track: boolean) =>
      roles.filter((role) => mayRenewalCost(role, { track, staff: true }));
    expect(who(true)).toEqual(["owner", "manager"]);
    expect(who(false)).toEqual([]);
  });

  it.each(["en", "th"] as const)("the renewal form names none (%s)", (locale) => {
    const form = (showCost: boolean) =>
      html(<RenewalForm slug="s" id="u" currency="THB" showCost={showCost} />, locale);
    expect(form(true)).toMatch(COST);
    expect(form(false)).not.toMatch(COST);
  });

  it("Settings › Fleet care has no card for them", async () => {
    const page = html(
      await FleetCareSettingsPage({
        params: Promise.resolve({ tenant: "s" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(page).toContain("Fleet care");
    expect(page).not.toMatch(COST);
  });

  it("no message about a renewal that can't be saved, and not the Cash report's note, names a cost", () => {
    for (const messages of [en, th]) {
      const said = [
        messages.FormErrors.invalid_renewal,
        messages.FleetCare.refusal.invalid_renewal,
        messages.Reports.cashOut.note,
      ];
      for (const text of said) expect(text).not.toMatch(/cost|ค่าใช้จ่าย|ค่าซ่อม/i);
    }
  });
});
