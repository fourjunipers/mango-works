import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/app/[tenant]/orders/[id]/mail-actions", () => ({ sendOrderMail: vi.fn() }));
import type { LateMail } from "@/lib/order-mail";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { LateMails } from "./late-mails";

const mail = (over: Partial<LateMail> = {}): LateMail => ({
  key: "overdue_customer:o", kind: "overdue_customer", state: "offer", order_id: "o", order_number: 1042, days: 3,
  timezone: "Asia/Bangkok", name: "Ann", email: "renter@example.test", returned: null, reply: true,
  rentals: [{ product_name: "Honda Click 125", plate: "1กข 234" }], ...over,
});
const html = (mails: LateMail[], locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      <LateMails slug="s" mails={mails} />
    </NextIntlClientProvider>,
  );

it("nobody to remind: nothing there", () => expect(html([])).toBe(""));
it("who, which order, how late, what is out, and Send", () => {
  const out = html([mail(), mail({ key: "e", kind: "end_of_rental", days: null })]);
  for (const part of ["Ann", "Order #1042", "3 days late", "Honda Click 125 1กข 234", "Rental ended", "Send by email", 'href="/s/orders/o"'])
    expect(out).toContain(part);
  expect(html([mail()], "th")).toContain("เกินกำหนด 3 วัน");
});
