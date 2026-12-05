/**
 * The unit timeline rendered to HTML (no DOM in these tests: react-dom/server,
 * as components/order/order-page.test.tsx does). What a phone and a
 * read-only member get, what a desktop editor gets, and that every booking
 * says where it stands in words. The drag rules themselves are in
 * lib/gantt.test.ts; the drags end to end in e2e/calendar.spec.ts.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import th from "../../../messages/th.json";
import type { GanttBlock, GanttRow, Timeline } from "@/lib/gantt";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock("./actions", () => ({ orderForChange: async () => ({ ok: false, reason: "x" }) }));
vi.mock("@/components/order/change-dialogs", () => ({ ChangeDialogs: () => null }));

const { Gantt } = await import("./gantt");

const H = 3_600_000;
const D = 24 * H;
const FROM = Date.parse("2030-03-09T17:00:00Z"); // 10 March, midnight in Bangkok
const at = (ms: number) => new Date(ms).toISOString();

const bar = (over: Partial<GanttBlock>): GanttBlock => ({
  blockId: "b1",
  kind: "allocation",
  blockStart: at(FROM + D),
  blockEnd: at(FROM + 3 * D),
  startsAt: at(FROM + D),
  endsAt: at(FROM + 3 * D),
  reservationId: "r1",
  orderId: "11111111-1111-1111-1111-111111111111",
  number: 12,
  rentalId: "n1",
  state: "reserved",
  overdue: false,
  atRisk: [],
  customerName: "Ann Lee",
  note: null,
  ...over,
});

const row = (over: Partial<GanttRow>): GanttRow => ({
  unitId: "u1",
  productId: "click",
  productName: "Honda Click 160",
  productType: "vehicle",
  plate: "DEMO-006",
  status: "active",
  locationId: "p1",
  blocks: [],
  ...over,
});

const timeline: Timeline = {
  rows: [
    row({
      blocks: [
        bar({}),
        bar({
          blockId: "b2",
          reservationId: "r2",
          rentalId: "n2",
          number: 13,
          state: "out",
          overdue: true,
          startsAt: at(FROM + 4 * D),
          endsAt: at(FROM + 5 * D),
          blockStart: at(FROM + 4 * D),
          blockEnd: at(FROM + 5 * D),
        }),
      ],
    }),
    row({
      unitId: "u2",
      plate: "DEMO-007",
      status: "maintenance",
      blocks: [
        bar({
          blockId: "d1",
          kind: "downtime",
          reservationId: null,
          orderId: null,
          number: null,
          rentalId: null,
          state: null,
          customerName: null,
          note: "Brakes",
        }),
      ],
    }),
  ],
  unassigned: [
    {
      reservationId: "r3",
      orderId: "33333333-3333-3333-3333-333333333333",
      number: 14,
      rentalId: "n3",
      productId: "click",
      productName: "Honda Click 160",
      startsAt: at(FROM + 2 * D),
      endsAt: at(FROM + 3 * D),
      shortage: 1,
      state: "reserved",
      customerName: null,
    },
  ],
};

function render(
  over: { canEdit?: boolean; initialWide?: boolean; timeline?: Timeline; now?: number } = {},
  locale: "en" | "th" = "en",
) {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="Asia/Bangkok"
      onError={(e) => {
        throw e;
      }}
    >
      <Gantt
        slug="bsr"
        timeline={over.timeline ?? timeline}
        from={FROM}
        to={FROM + 14 * D}
        days={Array.from({ length: 14 }, (_, i) => ({
          day: at(FROM + i * D + 7 * H).slice(0, 10),
          start: FROM + i * D,
        }))}
        timeZone="Asia/Bangkok"
        nowIso={at(over.now ?? FROM + 4 * D + 12 * H)}
        canEdit={over.canEdit ?? true}
        stepMinutes={15}
        initialWide={over.initialWide}
      />
    </NextIntlClientProvider>,
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the unit timeline", () => {
  it("on a phone width it only reads: no handles, nothing draggable, a tap opens the order", () => {
    // The first render is narrow (useWide starts false until the screen says otherwise).
    const html = render({ canEdit: true });
    expect(html).not.toContain("bar-end-");
    expect(html).not.toContain('data-draggable="true"');
    expect(html).toContain('href="/bsr/orders/11111111-1111-1111-1111-111111111111"');
    expect(text(html)).toContain("On a phone the calendar only shows bookings");
  });

  it("on a desktop an owner, manager or staff member gets drag handles on held, reserved and out bookings only", () => {
    const html = render({ canEdit: true, initialWide: true });
    expect(html).toContain('data-testid="bar-end-n1"');
    expect(html).toContain('data-testid="bar-end-n2"');
    expect(html.match(/data-draggable="true"/g)).toHaveLength(2);
    // Downtime is never dragged.
    expect(html).toMatch(/data-testid="block-d1"[^>]*data-draggable="false"/);
    expect(text(html)).toContain("Drag a booking to another vehicle");
  });

  it("for mechanics and drivers it only reads, also on a desktop, and links to no order", () => {
    const html = render({ canEdit: false, initialWide: true });
    expect(html).not.toContain("bar-end-");
    expect(html).not.toContain("/bsr/orders/");
    expect(text(html)).toContain("owners, managers and staff change them");
  });

  it("says each booking's order, customer and state in words, never by colour alone", () => {
    const t = text(render({ canEdit: true, initialWide: true }));
    expect(t).toContain("#12 · Ann Lee · reserved");
    expect(t).toContain("#13 · Ann Lee · overdue");
    expect(t).toContain("Off the road · Brakes");
    expect(t).toContain("#14 · Honda Click 160 · short 1 vehicle");
    expect(t).toContain("In repair");
    expect(t).toContain("No vehicle yet");
  });

  it("draws an overdue rental to now, not to its booked end: due back 09:00, still out at 15:00, drawn to 15:00", () => {
    const start = FROM + D; // 11 March, midnight in Bangkok
    const due = start + 9 * H;
    const now = start + 15 * H;
    const html = render({
      initialWide: true,
      now,
      timeline: {
        rows: [
          row({
            blocks: [
              bar({
                state: "out",
                overdue: true,
                startsAt: at(start),
                endsAt: at(due),
                blockStart: at(start),
                blockEnd: at(due),
              }),
            ],
          }),
        ],
        unassigned: [],
      },
    });
    const style = html.match(/data-testid="bar-n1"[^>]*style="([^"]*)"/)?.[1] ?? "";
    const width = Number(style.match(/width:([\d.]+)%/)?.[1]);
    const span = 14 * D;
    expect(width).toBeCloseTo(((now - start) / span) * 100, 6);
    // Its booked times are still what it says in words.
    expect(html).toContain('data-ends="' + at(due) + '"');
  });

  it("renders in Thai", () => {
    const t = text(render({ canEdit: true, initialWide: true }, "th"));
    expect(t).toContain("จองแล้ว");
    expect(t).toContain("งดใช้งาน");
    expect(t).toContain("ยังไม่มีรถ");
  });
});
