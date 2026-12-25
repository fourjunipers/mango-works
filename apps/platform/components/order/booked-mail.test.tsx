import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { BookedMailFailed } from "./booked-mail";

it("one amber line, in both languages", () => {
  const html = (locale: "en" | "th") =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
        <BookedMailFailed />
      </NextIntlClientProvider>,
    );
  expect(html("en")).toContain("The booking email could not be sent.");
  expect(html("en")).toContain("bg-highlight");
  expect(html("th")).toMatch(/[\u0e00-\u0e7f]/);
});
