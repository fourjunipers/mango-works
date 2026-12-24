/** New order's three buttons, rendered to HTML (one-order-page.md, part C). */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { SaveButtons, type SaveButtonsProps } from "./save-buttons";

const render = (over: Partial<SaveButtonsProps> = {}, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <SaveButtons
        saveable
        customerMissing={false}
        state={{ can: true, short: 0 }}
        holdEnds="15:40"
        plateChosen={false}
        onPlace={() => {}}
        {...over}
      />
    </NextIntlClientProvider>,
  );
const button = (html: string, how: string) => {
  const m = new RegExp(`<button[^>]*data-testid="new-${how}"[^>]*>([^<]*)`).exec(html);
  return { off: m?.[0].includes(' disabled=""'), text: m?.[1] };
};

describe("Reserve, Hold and Save as draft", () => {
  it("all free: Reserve, and the hold names the time it ends", () => {
    const html = render();
    expect(button(html, "reserve")).toEqual({ off: false, text: "Reserve" });
    expect(button(html, "hold")).toEqual({ off: false, text: "Hold until 15:40" });
    expect(button(html, "draft")).toEqual({ off: false, text: "Save as draft" });
  });
  it("short without overbooking: Reserve and Hold are off, the draft isn't", () => {
    const html = render({ state: { can: false, short: 1 } });
    expect(button(html, "reserve")).toEqual({ off: true, text: "Reserve" });
    expect(button(html, "hold").off).toBe(true);
    expect(button(html, "draft").off).toBe(false);
  });
  it("short with overbooking: the button says how many", () => {
    const html = render({ state: { can: true, short: 2 } });
    expect(button(html, "reserve")).toEqual({ off: false, text: "Reserve, 2 short" });
  });
  it("no customer: Reserve waits, Hold doesn't", () => {
    const html = render({ customerMissing: true });
    expect(button(html, "reserve").off).toBe(true);
    expect(button(html, "hold").off).toBe(false);
  });
  it("no price yet: all off", () => {
    const html = render({ saveable: false });
    for (const how of ["reserve", "hold", "draft"]) expect(button(html, how).off).toBe(true);
  });
  it("a chosen plate: the draft doesn't keep it, said under the button", () => {
    expect(render({ plateChosen: true })).toContain("the vehicle you chose isn&#x27;t kept");
    expect(render()).not.toContain("isn&#x27;t kept");
  });
  it("Thai", () => {
    expect(button(render({}, "th"), "hold").text).toBe("กันรถไว้ถึง 15:40");
    expect(button(render({ state: { can: true, short: 1 } }, "th"), "reserve").text).toBe("จอง (ขาด 1)");
  });
});
