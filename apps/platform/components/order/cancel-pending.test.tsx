/** Check-out PR 2, after its check: a cancel waits while another call runs. */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { reservedOrder } from "@/lib/order-view-fixtures";
import { CancelRentalView } from "./cancel-rental";

const confirm = (pending: boolean) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <CancelRentalView
        order={reservedOrder}
        shown={{
          pricedAs: "booked",
          before: 180000,
          total: 90000,
          balance: 90000,
          changed: [],
          couponOff: null,
          taxChanged: false,
          deposit: { before: 0, after: 0 },
        }}
        extras={[]}
        refused={null}
        said={null}
        holdOpen={false}
        staffCharge={null}
        depositBack={0}
        busy={false}
        pending={pending}
        onPriceAgain={vi.fn()}
        onConfirm={vi.fn()}
        onBack={vi.fn()}
      />
    </NextIntlClientProvider>,
  ).match(/<button[^>]*data-testid="cancel-rental-confirm"[^>]*>/)![0];

describe("the cancel dialog's button", () => {
  it("waits while another call is on its way", () => {
    expect(confirm(true)).toMatch(/\sdisabled(=|\s|>)/);
    expect(confirm(false)).not.toMatch(/\sdisabled(=|\s|>)/);
  });
});
