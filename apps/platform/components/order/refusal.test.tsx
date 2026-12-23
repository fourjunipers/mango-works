/**
 * Check-out PR 2, after its check: the questions about readings, at the top
 * of the page when their dialog was closed, in words and never as a code.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { RefusalMessage } from "./refusal";

const shown = (reason: string, locale: "en" | "th") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      <RefusalMessage refusal={{ ok: false, reason }} currency="THB" timeZone="Asia/Bangkok" />
    </NextIntlClientProvider>,
  ).replace(/<[^>]*>/g, "");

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
