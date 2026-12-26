/**
 * Fleet care 3: the pickup dialog's "Before handing over" box. A renewal at
 * check-out is a warning, never a block: Confirm stays enabled and the call
 * carries nothing new. Rendered to HTML as order-page.test.tsx does.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { Renewal } from "@/lib/renewals";
import { FIXTURE_NOW, reservedOrder } from "@/lib/order-view-fixtures";
import type { OrderView } from "@/lib/order-view";
import { handoverChecks, startChecks, type ChecksAction } from "@/lib/handover-checks";
import { EarlyPickUp, PickUpForm } from "./pickup-form";

// reservedOrder's Honda Click is booked 28 Nov → 5 Dec 2026 (Bangkok); the
// fixtures' "now" is 26 Nov.
const order: OrderView = {
  ...reservedOrder,
  rentals: reservedOrder.rentals.map((r) => ({
    ...r,
    unitId: "u1",
    unitStatus: "active",
  })),
};

const renewal = (id: string, more: Partial<Renewal>): Renewal => ({
  id,
  unit_id: "u1",
  kind: "compulsory_insurance",
  provider: null,
  reference_no: null,
  starts_at: null,
  expires_at: "2027-06-01",
  ...more,
});

/** The vehicle's reading is typed (check-out PR 2; handover-checks.test.tsx). */
const checks = {
  state: (
    [
      {
        type: "loaded",
        setup: {
          unit: "km",
          vehicles: order.rentals.map((r) => ({
            rentalId: r.id,
            unitId: "u1",
            name: r.productName,
            plate: r.plate,
            currentKm: 12_000,
            lastReadingAt: null,
            out: null,
          })),
        },
      },
      ...order.rentals.map((r) => ({
        type: "edit" as const,
        rentalId: r.id,
        patch: { odometer: "12100" },
      })),
    ] satisfies ChecksAction[]
  ).reduce(handoverChecks, startChecks),
  dispatch: vi.fn(),
  reload: vi.fn(),
};

function render(renewals: Renewal[], locale: "en" | "th" = "en", toPay = 0) {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <PickUpForm
        rentalId={null}
        order={order}
        renewals={renewals}
        now={FIXTURE_NOW}
        pending={false}
        checks={checks}
        toPay={toPay}
        onTakePayment={vi.fn()}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
}

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

/** The Confirm button: the dialog's submit button. */
const confirm = (html: string) =>
  html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";

describe("PickUpForm › Before handing over", () => {
  it("lists an expired renewal and one that expires during the rental", () => {
    const html = render([
      renewal("a", { expires_at: "2026-11-23" }),
      renewal("b", { kind: "road_tax", expires_at: "2026-12-01" }),
    ]);
    const words = text(html);
    expect(html).toContain('data-testid="handover-warnings"');
    expect(words).toContain("Before handing over");
    expect(words).toContain("Insurance (compulsory)");
    expect(words).toContain("Expired 3 days ago");
    expect(words).toContain("Road tax expires during this rental");
    expect(words).toContain("1กข 4822");
  });

  it("leaves Confirm enabled", () => {
    const html = render([renewal("a", { expires_at: "2026-11-23" })]);
    expect(html).toContain('data-testid="handover-warnings"');
    expect(confirm(html)).not.toBe("");
    // The attribute, not the button's "disabled:" styling classes.
    expect(confirm(html)).not.toMatch(/\sdisabled(=|\s|>)/);
  });

  it("shows no box when every renewal is good past the rental", () => {
    const html = render([renewal("a", { expires_at: "2027-06-01" })]);
    expect(html).not.toContain("handover-warnings");
    expect(text(html)).not.toContain("Before handing over");
  });

  it("shows no box for a vehicle that has left the fleet", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <PickUpForm
          rentalId={null}
          order={{
            ...order,
            rentals: order.rentals.map((r) => ({ ...r, unitStatus: "sold" })),
          }}
          renewals={[renewal("a", { expires_at: "2026-11-23" })]}
          now={FIXTURE_NOW}
          pending={false}
          checks={checks}
          toPay={0}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    expect(html).not.toContain("handover-warnings");
  });

  it("says it in Thai too", () => {
    const words = text(
      render([renewal("b", { kind: "road_tax", expires_at: "2026-12-01" })], "th"),
    );
    expect(words).toContain("ก่อนส่งมอบรถ");
    expect(words).toContain("หมดอายุระหว่างการเช่านี้");
  });
});

/** Plan 17.4: the pickup takes no money, and is never refused for it. */
describe("PickUpForm › money that is open", () => {
  const button = (html: string) =>
    text(/<button[^>]*type="submit"[^>]*>.*?<\/button>/.exec(html)![0]).trim();

  it("one line with Take payment, and the button says what is not paid; it can be pressed", () => {
    const html = render([], "en", 275_000);
    expect(html).toContain('data-testid="pickup-to-pay"');
    expect(text(html)).toMatch(/To pay THB\s2,750\.00\s+·\s+Take payment/);
    expect(button(html)).toMatch(/^Pick up, THB\s2,750\.00 not paid$/);
    expect(confirm(html)).not.toMatch(/\sdisabled(=|\s|>)/);
  });

  it("nothing open: no line, and Pick up", () => {
    const html = render([]);
    expect(html).not.toContain("pickup-to-pay");
    expect(button(html)).toBe("Pick up");
  });

  it("no tick, no amount and no way of paying is left on it", () => {
    const html = render([], "en", 275_000);
    expect(html).not.toMatch(/type="(checkbox|radio)" (name="method"|checked)/);
    expect(html).not.toContain("pickup-deposit");
  });

  it("in Thai", () => {
    expect(text(render([], "th", 275_000))).toMatch(/ยังไม่ชำระ ฿2,750\.00/);
  });
});

describe("EarlyPickUp: more than an hour before the start", () => {
  const asked = (startsAt: string, locale: "en" | "th" = "en") =>
    text(
      renderToStaticMarkup(
        <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
          <EarlyPickUp
            startsAt={startsAt}
            order={order}
            now={FIXTURE_NOW}
            pending={false}
            onChangeDates={vi.fn()}
            onConfirm={vi.fn()}
          />
        </NextIntlClientProvider>,
      ),
    );
  // 14:00 in the shop (Bangkok) on a day.
  const at14 = (day: string) => `${day}T07:00:00Z`;

  it("one question with the time, the way to Change dates, and Pick up", () => {
    const words = asked(at14(FIXTURE_NOW.toISOString().slice(0, 10)));
    expect(words).toMatch(/The rental starts at (14:00|2:00\sPM)\. Pick up now\?/);
    expect(words).toMatch(/Change dates\s+Pick up/);
  });
  it("on another day the question says which", () => {
    expect(asked(at14("2026-11-28"))).toMatch(/starts at .*28.*\. Pick up now\?/);
  });
  it("in Thai", () => {
    expect(asked(at14("2026-11-28"), "th")).toContain(th.OrderActions.pickUp.changeDates);
  });
});
