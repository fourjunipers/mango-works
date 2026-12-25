/**
 * Check-out PR 2: the odometer and fuel fields of the pickup and Return
 * dialogs, the comparison, and the order page's Check-out / Check-in block,
 * rendered to HTML as order-page.test.tsx does.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import {
  handoverChecks,
  startChecks,
  type CheckRecord,
  type ChecksAction,
  type HandoverLine,
  type HandoverVehicle,
} from "@/lib/handover-checks";
import { reservedOrder, FIXTURE_NOW } from "@/lib/order-view-fixtures";
import { HandoverBlock } from "./handover-block";
import { HandoverCheckFields, type HandoverChecks } from "./handover-check-fields";
import { PickUpForm } from "./pickup-form";

function render(node: ReactNode, locale: "en" | "th" = "en") {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  );
}
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

const RENTAL = reservedOrder.rentals[0].id;
const bike = (more: Partial<HandoverVehicle> = {}): HandoverVehicle => ({
  rentalId: RENTAL,
  unitId: "u1",
  name: "Honda Click 125i",
  plate: "1กข 4822",
  currentKm: 12_000,
  lastReadingAt: null,
  out: null,
  ...more,
});
const checks = (vehicles: HandoverVehicle[], ...actions: ChecksAction[]): HandoverChecks => ({
  state: [
    { type: "loaded", setup: { unit: "km", vehicles } } as ChecksAction,
    ...actions,
  ].reduce(handoverChecks, startChecks),
  dispatch: vi.fn(),
  reload: vi.fn(),
});
const edit = (patch: Extract<ChecksAction, { type: "edit" }>["patch"]): ChecksAction => ({
  type: "edit",
  rentalId: RENTAL,
  patch,
});
const pickup = (c: HandoverChecks) =>
  render(
    <PickUpForm
      rentalId={null}
      order={reservedOrder}
      renewals={[]}
      now={FIXTURE_NOW}
      pending={false}
      checks={c}
      toPay={0}
      onClose={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
const confirmDisabled = (html: string) =>
  /\sdisabled(=|\s|>)/.test(html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "none");

describe("the pickup dialog's fields", () => {
  it("an empty odometer box in the shop's unit, the last reading under it, fuel not touched; Confirm waits", () => {
    const html = pickup(checks([bike()]));
    expect(text(html)).toContain("Odometer (km)");
    expect(text(html)).toContain("Last reading 12,000 km");
    expect(text(html)).toContain("Not touched yet");
    expect(html).toContain('aria-valuetext="Not touched yet"');
    expect(html).not.toContain('data-testid="fuel-clear"');
    expect(confirmDisabled(html)).toBe(true);
  });

  it("a reading typed: Confirm is on, with the fuel never touched", () => {
    expect(confirmDisabled(pickup(checks([bike()], edit({ odometer: "12100" }))))).toBe(false);
  });

  it("No reading hides the box and asks why; Confirm waits for the reason", () => {
    const html = pickup(checks([bike()], edit({ noReading: true })));
    expect(html).not.toContain('data-testid="odometer"');
    expect(text(html)).toContain("Why there is no reading");
    expect(confirmDisabled(html)).toBe(true);
    expect(
      confirmDisabled(pickup(checks([bike()], edit({ noReading: true, reason: "broken" })))),
    ).toBe(false);
  });

  it("the word Fuel names the slider and is no label: a tap on it would click the slider", () => {
    const html = pickup(checks([bike()]));
    const slider = html.match(/<input[^>]*data-testid="fuel"[^>]*>/)![0];
    const id = slider.match(/\sid="([^"]+)"/)?.[1];
    if (id) expect(html).not.toContain(`for="${id}"`);
    const named = slider.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(named).toBeDefined();
    expect(html).toMatch(new RegExp(`<span id="${named}"[^>]*>Fuel</span>`));
  });

  it("a level set says it and can be cleared", () => {
    for (const [fuel, words] of [[0, "Empty"], [6, "6/8"], [8, "Full"]] as const) {
      const html = pickup(checks([bike()], edit({ fuel })));
      expect(html).toContain(`aria-valuetext="${words}"`);
      expect(html).toContain('data-testid="fuel-clear"');
      expect(text(html)).not.toContain("Not touched yet");
    }
  });

  it("a lower reading is asked about, with the current one", () => {
    const html = pickup(checks([bike()], edit({ odometer: "11900" })));
    expect(text(html)).toContain(
      "Are you sure? 11,900 km is lower than the current reading (12,000 km).",
    );
    expect(confirmDisabled(html)).toBe(true);
  });

  it("a vehicle line with no unit shows no fields (it is not in the setup), and is blocked by the database as before", () => {
    const html = pickup(checks([]));
    expect(html).not.toContain("handover-check");
    expect(confirmDisabled(html)).toBe(false);
  });

  it("three vehicles: three sets of fields, each named", () => {
    const html = render(
      <HandoverCheckFields
        kind="out"
        checks={checks([
          bike(),
          bike({ rentalId: "r2", plate: "B-2" }),
          bike({ rentalId: "r3", plate: "C-3" }),
        ])}
      />,
    );
    expect(html.split('data-testid="odometer"').length - 1).toBe(3);
    for (const plate of ["1กข 4822", "B-2", "C-3"]) expect(text(html)).toContain(plate);
  });

  it("the shop's unit changed: said, never converted", () => {
    const html = pickup(
      checks([bike()], edit({ odometer: "12100" }), {
        type: "loaded",
        setup: { unit: "mi", vehicles: [bike()] },
      }),
    );
    expect(text(html)).toContain("The shop's distance unit changed from km to mi");
    expect(text(html)).toContain("Odometer (mi)");
    expect(html).not.toContain("12100");
  });

  it("there is no 'No fuel gauge' tick", () => {
    expect(text(pickup(checks([bike()])))).not.toContain("No fuel gauge");
  });
});

const record = (km: number | null, more: Partial<CheckRecord> = {}): CheckRecord => ({
  km,
  typed: km,
  unit: km === null ? null : "km",
  fuel: null,
  reason: null,
  at: "2026-12-20T03:00:00Z",
  by: "Ploy",
  ...more,
});

describe("the Return dialog's comparison", () => {
  const back = (out: CheckRecord | null, ...actions: ChecksAction[]) =>
    text(render(<HandoverCheckFields kind="in" checks={checks([bike({ out })], ...actions)} />));

  it("out, in, driven; fuel out, in and how much lower", () => {
    const words = back(record(12_000, { fuel: 8 }), edit({ odometer: "12350", fuel: 6 }));
    expect(words).toContain("Out 12,000 km");
    expect(words).toContain("In 12,350 km");
    expect(words).toContain("Driven 350 km");
    expect(words).toContain("Full");
    expect(words).toContain("6/8");
    expect(words).toContain("2/8 lower");
  });

  it("No reading: 'No check-in reading'; below the check-out reading: can't be worked out", () => {
    expect(back(record(12_000), edit({ noReading: true, reason: "x" }))).toContain(
      "Driven No check-in reading",
    );
    expect(back(record(12_000), edit({ odometer: "11900" }))).toContain(
      "Driven Can't be worked out",
    );
  });

  it("no check-out record reads 'No reading'", () => {
    expect(back(null, edit({ odometer: "12350" }))).toContain("Out No reading");
  });
});

describe("the order page's Check-out / Check-in block", () => {
  const line = (more: Partial<HandoverLine>): HandoverLine => ({
    reservationId: "res-1",
    rentalId: RENTAL,
    plate: "1กข 4822",
    returned: true,
    out: record(12_000, { fuel: 8 }),
    in: record(12_350, { fuel: null, by: "Somchai" }),
    ...more,
  });
  const block = (lines: HandoverLine[], locale: "en" | "th" = "en") =>
    render(<HandoverBlock lines={lines} currency="THB" timeZone="Asia/Bangkok" />, locale);

  it("km and fuel out, km and fuel in, driven, who and when; fuel nobody recorded says so", () => {
    const words = text(block([line({})]));
    for (const part of [
      "Check-out / Check-in",
      "12,000 km",
      "Full",
      "12,350 km",
      "Fuel not recorded",
      "Driven 350 km",
      "Ploy",
      "Somchai",
      "Dec 20, 10:00",
    ])
      expect(words).toContain(part);
  });

  it("a reason is shown; a missing record and one with nothing in it both read 'No reading'", () => {
    expect(text(block([line({ in: record(null, { reason: "odometer broken" }) })]))).toContain(
      "No reading: odometer broken",
    );
    const missing = text(block([line({ in: null })]));
    expect(missing).toContain("No reading");
    expect(missing).toContain("Can't be worked out");
    expect(missing).not.toContain("Fuel not recorded");
    expect(text(block([line({ in: record(null) })]))).not.toContain("Fuel not recorded");
  });

  it("still out: no check-in and no driven yet", () => {
    const words = text(block([line({ returned: false, in: null })]));
    expect(words).toContain("12,000 km");
    expect(words).not.toContain("No reading");
    expect(words).not.toContain("Driven");
  });

  it("two vehicles after a swap: a line each and one total, or no total that can be worked out", () => {
    const second = line({ reservationId: "res-2", plate: "B-2", out: record(100), in: record(150) });
    expect(text(block([line({}), second]))).toContain("Driven in all 400 km");
    expect(text(block([line({ out: null }), second]))).toContain(
      "Driven in all Can't be worked out",
    );
  });

  it("nothing handed over: no block", () => {
    expect(block([])).toBe("");
  });

  it("'Correct reading' under each record there is, for an owner or a manager only", () => {
    const own = { id: "i-out" };
    const lines = [
      line({ out: record(12_000, own), in: record(12_350, { id: "i-in" }) }),
      line({ reservationId: "res-2", plate: "B-2", out: null, in: record(150, { id: "i-2" }) }),
    ];
    // Staff: no handler, no button.
    expect(block(lines)).not.toContain("correct-reading");
    const html = render(
      <HandoverBlock lines={lines} currency="THB" timeZone="Asia/Bangkok" onCorrect={vi.fn()} />,
    );
    // Three records, three buttons, each saying whose reading it corrects.
    const names = [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(names).toEqual([
      "Correct reading, Check-out, 1กข 4822",
      "Correct reading, Check-in, 1กข 4822",
      "Correct reading, Check-in, B-2",
    ]);
  });

  it("a corrected record says who corrected it", () => {
    const words = text(block([line({ in: record(12_350, { corrected: true, by: "Nok" }) })]));
    expect(words).toContain("Corrected by Nok. Hand-over Dec 20, 10:00");
    expect(words).toContain("Ploy, Dec 20, 10:00");
  });

  it("in Thai", () => {
    const words = text(block([line({})], "th"));
    expect(words).toContain("ระยะทางที่ใช้");
    expect(words).toContain("เต็มถัง");
    expect(words).not.toMatch(/Driven|Full|Fuel/);
    expect(words).toContain("12,000 km");
    expect(words).not.toContain("กม.");
  });
});

describe("a swap's two readings", () => {
  const two = (locale: "en" | "th" = "en") =>
    render(
      <>
        <HandoverCheckFields
          kind="in"
          title={locale === "en" ? "Coming back" : "รถที่รับคืน"}
          named
          checks={checks([bike({ out: record(11_000) })])}
        />
        <HandoverCheckFields
          kind="out"
          title={locale === "en" ? "Going out" : "รถที่ส่งมอบ"}
          checks={checks([bike({ unitId: "u2", name: "Yamaha NMAX", plate: "B-2", currentKm: 500 })])}
        />
      </>,
      locale,
    );

  it("each reading has its own heading and its vehicle's name and plate beside it", () => {
    const [, back, out] = two().split('data-kind="');
    expect(text(back)).toMatch(/Coming back Honda Click 125i 1กข 4822 Odometer \(km\)/);
    expect(text(back)).toContain("Last reading 12,000 km");
    expect(text(back)).not.toContain("Yamaha");
    expect(text(out)).toMatch(/Going out Yamaha NMAX B-2 Odometer \(km\)/);
    expect(text(out)).toContain("Last reading 500 km");
    expect(text(out)).not.toContain("Honda");
    // Only the one coming back is compared with its check-out.
    expect(text(back)).toContain("Driven");
    expect(text(out)).not.toContain("Driven");
  });

  it("km stays in small letters in Thai", () => {
    expect(text(two("th"))).toContain("(km)");
    expect(text(two("th"))).not.toContain("กม.");
  });
});

describe("Correct reading: a reading turned into 'No reading'", () => {
  const start = { odometer: "130500", noReading: false, reason: "", fuel: 8 };
  const wrong = (more: Partial<HandoverVehicle> = {}, ...actions: ChecksAction[]) =>
    checks([bike({ currentKm: 130_500, start, hadReading: true, ...more })], ...actions);
  const box = (c: HandoverChecks, locale: "en" | "th" = "en") =>
    text(render(<HandoverCheckFields kind="out" named compared={false} checks={c} />, locale));
  const none = edit({ noReading: true });

  it("says the odometer stays, with the vehicle's reading and what to do instead", () => {
    expect(box(wrong({}, none))).toContain(
      "This doesn't change the vehicle's odometer, now 130,500 km. To put it right, type the right reading instead.",
    );
    expect(box(wrong({}, none), "th")).toContain(
      "การเลือกนี้ไม่เปลี่ยนเลขไมล์ของรถ ซึ่งตอนนี้คือ 130,500 km ถ้าต้องการแก้ให้ถูกต้อง ให้กรอกเลขไมล์ที่ถูกต้องแทน",
    );
  });

  it("not before it is ticked, nor on a record that had no reading", () => {
    expect(box(wrong())).not.toContain("doesn't change the vehicle's odometer");
    expect(box(wrong({ hadReading: false }, none))).not.toContain("doesn't change the vehicle's odometer");
  });
});
