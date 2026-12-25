/** Under a canceled online booking: was the customer told, and may it be sent (rendered to HTML). */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import { canceledMailStates, type CanceledMail } from "@/lib/canceled-mail";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { CanceledMailNotice } from "./canceled-mail";

const html = (mail: CanceledMail, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <CanceledMailNotice mail={mail} currency="THB" timeZone="Asia/Bangkok" pending={false} onSend={() => {}} />
    </NextIntlClientProvider>,
  );
const at = "2026-12-21T03:05:00Z";

describe("the mail about a canceled online booking", () => {
  it("offers to send only while the customer may not have it", () => {
    const button = (state: CanceledMail["state"]) => /<button[^>]*>([^<]*)</.exec(html({ state, at }))?.[1] ?? null;
    expect(canceledMailStates.map((state) => [state, button(state)])).toEqual([
      ["offer", "Send email"],
      ["no_email", null],
      ["waiting", null],
      ["sent", null],
      ["not_sent", "Send again"],
      ["unclear", "Send again"],
    ]);
  });
  it("says when it was sent, by the shop's clock, and warns before a second one", () => {
    expect(html({ state: "sent", at })).toContain("10:05");
    expect(html({ state: "unclear", at })).toContain("twice");
  });
  it("has its Thai words", () => {
    for (const state of canceledMailStates) expect(html({ state, at }, "th")).toMatch(/[\u0e00-\u0e7f]/);
  });
});
