/** The agreement on the customer's own phone: empty details, no word for staff, and its endings. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { offerFixture, SHOP_NOW } from "@/lib/agreement/fixtures";
import { linkPageMessages } from "@/lib/agreement/page-messages";
import { countryChoices } from "@/lib/customer-choices";
import { LinkAgreementPage, LinkEnding } from "./link-wrapper";

const text = (html: string) => html.replace(/<[^>]+>/g, "\n").replaceAll("&#x27;", "'");

describe("the page", () => {
  it("has the terms and the rental, but no detail of the customer, and sends nobody to the staff", async () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
        <LinkAgreementPage
          link={"b".repeat(64)} pageKey="a0000000-0000-4000-8000-000000000001" offer={offerFixture()} nowIso={SHOP_NOW}
          countries={{ en: countryChoices("en", ""), th: countryChoices("th", "") }}
          messages={{ en: await linkPageMessages("en"), th: await linkPageMessages("th") }}
        />
      </NextIntlClientProvider>,
    );
    expect(html).toContain("Honda Click");
    for (const field of ["name", "phone", "email"]) expect(html).toMatch(new RegExp(`<input[^>]*id="at-${field}"[^>]*value=""`));
    expect(html).not.toMatch(/Anna|\bstaff\b/i);
    expect(text(html)).toContain("Not right? Tell the shop before you sign.");
    expect(html).not.toContain("<a ");
  });
  it.each(["en", "th"] as const)("%s: no word of the link's page sends to the staff or gives the device back", async (language) => {
    const { said, notRight, link } = (await linkPageMessages(language)) as Record<string, unknown>;
    const shown = { ...(said as Record<string, string>) };
    // Only offered on the shop's device.
    delete shown.signIn;
    expect(JSON.stringify([shown, notRight, link]).replace(/"\w+":/g, "")).not.toMatch(/staff|device|พนักงาน|เครื่อง/i);
  });
});

describe("the endings", () => {
  const draw = (end: Parameters<typeof LinkEnding>[0]["end"], messages = en) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={messages as typeof en}>
        <LinkEnding end={end} />
      </NextIntlClientProvider>,
    );
  it("signed: thanks, and no way on", () => {
    expect(text(draw("signed"))).toContain("Signed. Thank you");
    expect(draw("signed")).not.toContain("<button");
    expect(text(draw("signed", th as unknown as typeof en))).toContain("ขอบคุณ");
  });
  it("changed: nothing was signed, and it can be read again", () => {
    expect(text(draw("order_changed"))).toMatch(/Nothing was signed\.[\s\S]*Read it again/);
  });
  it("over, and signed already: ask the shop; neither says that nothing was signed", () => {
    for (const end of ["over", "key_used"] as const) {
      expect(text(draw(end))).toContain("ask the shop");
      expect(text(draw(end))).not.toContain("Nothing");
    }
    expect(text(draw("over"))).toContain("This page is over");
  });
});
