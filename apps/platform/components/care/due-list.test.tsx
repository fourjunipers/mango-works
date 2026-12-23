// Fleet care 7 (issue 337): the due list as lines (a phone) and as a table
// (a computer): the same vehicles and tasks in both, a vehicle that is out
// marked, its open jobs shown, and a place only in a shop with several.
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { vehicleStates } from "@/lib/due-list";
import type { ServiceBasis } from "@/lib/service-basis";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { DueLines, DueTable, type DueRow } from "./due-list";

const basis: ServiceBasis = {
  ok: true,
  as_of: "2035-03-10T05:00:00Z",
  defaults: { warn_km: 300, warn_days: 7 },
  tasks: {
    oil: { code: "oil", name: null, position: 1 },
    belt: { code: "belt", name: null, position: 2 },
    wash: { code: null, name: "Wash seat", position: 3 },
  },
  schedules: Object.fromEntries(
    (
      [
        ["oil", 3000, null],
        ["belt", null, 30],
        ["wash", 9000, null],
      ] as const
    ).map(([task_id, every_km, every_days]) => [
      task_id,
      {
        task_id,
        on: "product" as const,
        every_km,
        every_days,
        every_months: null,
        warn_km: null,
        warn_days: null,
      },
    ]),
  ),
  locations: { place: { time_zone: "Asia/Bangkok" } },
  units: [
    {
      unit_id: "u1",
      product_id: "p",
      location_id: "place",
      status: "active",
      current_km: 13_340,
      out_until: "2035-03-12T05:00:00Z",
      tasks: [
        ["belt", "2035-02-10", 12_000],
        ["oil", "2035-03-01", 10_000],
        ["wash", "2035-03-01", 13_000],
      ].map(([schedule_id, on, km]) => ({
        schedule_id: schedule_id as string,
        counted_from: {
          on: on as string,
          km: km as number,
          kind: "job" as const,
        },
      })),
    },
  ],
};
const row = (part: Partial<DueRow> = {}): DueRow => ({
  vehicle: vehicleStates(basis, new Date("2035-03-10T05:00:00Z"))[0]!,
  plate: "BKK-1",
  product: "Honda Click",
  location: null,
  zone: "Asia/Bangkok",
  href: "/shop/fleet/units/u1",
  jobs: [
    {
      job_id: "j",
      unit_id: "u1",
      // Still the 8th in UTC: the day is the vehicle's place's.
      opened_at: "2035-03-08T20:00:00Z",
      tasks: [{ task_id: "belt", code: "belt", name: null }],
    },
  ],
  ...part,
});
const render = (node: React.ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      timeZone="UTC"
      messages={locale === "en" ? en : th}
    >
      {node}
    </NextIntlClientProvider>,
  );
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("the lines", () => {
  const html = render(<DueLines rows={[row()]} unit="km" />);
  const said = text(html);

  it("say the vehicle's tasks worst first, and none that is fine", () => {
    expect(said).toMatch(
      /BKK-1 .*Honda Click.*Overdue Oil change: overdue by 340 km.*Due soon Belt: due in 2 days/,
    );
    expect(said).not.toContain("Wash seat");
  });
  it("mark a vehicle that is out, and show its open job on the place's day", () => {
    expect(said).toContain("Out, odometer as of pickup");
    expect(said).toContain("Open job since Mar 9, 2035: Belt");
    const inShop = row();
    inShop.vehicle = { ...inShop.vehicle, outUntil: null };
    expect(
      render(<DueLines rows={[{ ...inShop, jobs: [] }]} unit="km" />),
    ).not.toMatch(/Out, odometer|Open job/);
  });
  it("are in the shop's unit, and name the place when there are several", () => {
    expect(
      text(render(<DueLines rows={[row({ location: "Patong" })]} unit="mi" />)),
    ).toMatch(/Patong.*overdue by 211\.3 mi/);
  });
  it("are in Thai with no English left but the names", () => {
    const thai = text(render(<DueLines rows={[row()]} unit="km" />, "th"));
    expect(thai).toContain("340");
    expect(thai).not.toMatch(/Overdue|due|Open job|Out,/);
  });
});

describe("the table", () => {
  it("has a line for each task, with what it counts from, where it is due and what is left", () => {
    const html = render(<DueTable rows={[row()]} unit="km" places={false} />);
    expect(
      [...html.matchAll(/<th scope="col"[^>]*>([^<]*)/g)].map(
        ([, name]) => name,
      ),
    ).toEqual([
      "Vehicle",
      "Product",
      "Task",
      "State",
      "Counted from",
      "Due at",
      "Left",
    ]);
    const lines = html
      .split("<tr>")
      .slice(-2)
      .map((line) => text(`<tr>${line}`));
    expect(lines[0]).toMatch(/BKK-1.*Oil change Overdue .*13,000 km/);
    expect(lines[1]).toMatch(/^Belt Due soon .*Mar 12, 2035/);
    expect(html).toContain('rowSpan="2"');
  });
  it("has the place's column only in a shop with several", () => {
    const html = render(
      <DueTable rows={[row({ location: "Patong" })]} unit="km" places />,
    );
    expect(html).toContain(">Location<");
    expect(html).toContain(">Patong<");
  });
});
