// Fleet care 6 (issue 337): the Service section of a vehicle that is out on
// a rental. service_basis() says so (out_until, held by
// tests/db/service-basis.test.ts); here it is said once, above every task.
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ServiceBasis } from "@/lib/service-basis";
import type { TenantSummary } from "@/lib/session";
import en from "@/messages/en.json";
import { ServiceSection } from "./service-section";

const read = vi.hoisted(() => ({ basis: null as unknown }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { default: messages } = await import("@/messages/en.json");
  return {
    getLocale: async () => "en",
    getTranslations: async (namespace: "FleetCare") =>
      createTranslator({ locale: "en", messages, namespace }),
  };
});
vi.mock("@/lib/care-data", () => ({
  getUnitBasis: async () => read.basis,
  getServiceTasks: async () =>
    ["oil", "brakes"].map((code, i) => ({
      id: code,
      code,
      name: null,
      position: i + 1,
      archived: false,
    })),
  getScheduleRows: async () => ({}),
  getLastDone: async () => ({}),
  getWarnings: async () => ({ service_warn_km: 300, service_warn_days: 7 }),
}));
vi.mock("./service-actions", () => ({
  LastDoneButton: () => null,
  OwnScheduleButton: () => null,
}));

const schedule = (task_id: string) => ({
  task_id,
  on: "product" as const,
  every_km: 3000,
  every_days: null,
  every_months: null,
  warn_km: null,
  warn_days: null,
});
const counted_from = { on: "2035-03-01", km: 20000, kind: "start" as const };
const basis = (out_until: string | null): ServiceBasis => ({
  ok: true,
  as_of: "2035-03-02T00:00:00Z",
  defaults: { warn_km: 300, warn_days: 7 },
  tasks: {},
  schedules: { a: schedule("oil"), b: schedule("brakes") },
  locations: { place: { time_zone: "Asia/Bangkok" } },
  units: [
    {
      unit_id: "u",
      product_id: "p",
      location_id: "place",
      status: "active",
      current_km: 20000,
      out_until,
      tasks: [
        { schedule_id: "a", counted_from },
        { schedule_id: "b", counted_from },
      ],
    },
  ],
});
const drawn = async (out_until: string | null) => {
  read.basis = basis(out_until);
  const section = await ServiceSection({
    slug: "s",
    tenant: { id: "t", distanceUnit: "km" } as TenantSummary,
    role: "staff",
    unit: { id: "u", product_id: "p", status: "active" },
    productName: "Bike",
    now: new Date("2035-03-02T00:00:00Z"),
  });
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {section}
    </NextIntlClientProvider>,
  );
};
const LINE =
  "Out on a rental. The odometer is from pickup, so the distances may be further along.";

describe("a vehicle out on a rental", () => {
  it("is said once, above its tasks", async () => {
    const html = await drawn("2035-03-05T03:00:00Z");
    expect(html.split(LINE)).toHaveLength(2);
    expect(html.indexOf(LINE)).toBeLessThan(html.indexOf("Oil change"));
    expect(html).toContain("Brakes");
  });

  it("is not said of one that is in", async () => {
    const html = await drawn(null);
    expect(html).toContain("Oil change");
    expect(html).not.toContain("Out on a rental");
  });
});
