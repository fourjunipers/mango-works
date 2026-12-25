/** "Show PDF" and "Print, to sign by hand", as the server draws them. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { PrintToSign, ShowAgreementPdf } from "./agreement-pdf-links";

const draw = (locale: "en" | "th", what: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={{ en, th }[locale]}
      timeZone="UTC"
    >
      {what}
    </NextIntlClientProvider>,
  );
const links = (html: string) => html.match(/<a [\s\S]*?<\/a>/g) ?? [];

describe("the agreement's links", () => {
  it("Show PDF opens the signed one in a new tab, and a screen reader hears that", () => {
    for (const [locale, word] of [
      ["en", "Show PDF"],
      ["th", "ดู PDF"],
    ] as const) {
      const [link, ...more] = links(
        draw(
          locale,
          <ShowAgreementPdf slug="mine" orderId="o1" agreementId="a1" />,
        ),
      );
      expect(more).toEqual([]);
      expect(link).toContain('href="/mine/orders/o1/agreement/a1/pdf"');
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener"');
      expect(link).toContain(word);
      expect(link).toMatch(
        locale === "en" ? /opens in a new tab/ : /เปิดในแท็บใหม่/,
      );
      expect(link).toContain("min-h-11");
    }
  });
  it("to sign by hand: a link for each language of the shop's terms, named when there are two", () => {
    const both = links(
      draw(
        "en",
        <PrintToSign slug="mine" orderId="o1" languages={["en", "th"]} />,
      ),
    );
    expect(both).toHaveLength(2);
    expect(both[0]).toContain(
      'href="/mine/orders/o1/agreement/to-sign/pdf?language=en"',
    );
    expect(both[1]).toContain(
      'href="/mine/orders/o1/agreement/to-sign/pdf?language=th"',
    );
    expect(both[0]).toContain("Print, to sign by hand (English)");
    expect(both[1]).toContain("Print, to sign by hand (Thai)");
    const one = links(
      draw("th", <PrintToSign slug="mine" orderId="o1" languages={["th"]} />),
    );
    expect(one).toHaveLength(1);
    expect(one[0]).toContain("พิมพ์ไว้เซ็นด้วยปากกา");
    expect(one[0]).not.toContain("(ไทย)");
    expect(
      draw("en", <PrintToSign slug="mine" orderId="o1" languages={[]} />),
    ).toBe("");
  });
});
