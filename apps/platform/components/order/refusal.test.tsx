/**
 * Check-out PR 2, after its check: the questions about readings, at the top
 * of the page when their dialog was closed, in words and never as a code.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { RefusalMessage } from "./refusal";

vi.mock("server-only", () => ({}));
vi.mock("@mango/db/platform-server", () => ({}));
vi.mock("@mango/db/price-writer", () => ({}));
const { refusalOfError } = await import("@/lib/order-calls");

const shown = (reason: string, locale: "en" | "th") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      <RefusalMessage refusal={{ ok: false, reason }} currency="THB" timeZone="Asia/Bangkok" />
    </NextIntlClientProvider>,
  ).replace(/<[^>]*>/g, "").replaceAll("&#x27;", "'");

describe("a refusal about readings, its dialog closed", () => {
  it.each(["lower_reading", "check_missing", "check_mismatch"])("%s: in words, both languages", (reason) => {
    expect(shown(reason, "en")).toBe(
      "Nothing was saved: an odometer reading needs a look. Open the dialog again and check it.",
    );
    expect(shown(reason, "th")).toBe(
      "ยังไม่มีการบันทึก: ต้องตรวจสอบเลขไมล์ก่อน กรุณาเปิดกล่องอีกครั้งแล้วตรวจสอบเลขไมล์",
    );
  });
});

describe("the order's customer merged or deleted meanwhile (Reserve, Hold, Confirm, Add)", () => {
  it.each(["customer_merged", "customer_anonymised"] as const)("%s: raised by the database's guard, in words, both languages", (reason) => {
    const refusal = refusalOfError({ code: "P0001", message: reason });
    expect(refusal).toEqual({ ok: false, reason });
    expect(shown(refusal.reason, "en")).toBe(en.OrderActions.refusal[reason]);
    expect(shown(refusal.reason, "th")).toBe(th.OrderActions.refusal[reason]);
  });
});
