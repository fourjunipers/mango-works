/** The X at the end of a line, rendered to HTML (no DOM here). What a press does is in lib/remove-line.test.ts and e2e-built/remove-line.spec.ts. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { canceledOrder, reservedOrder } from "@/lib/order-view-fixtures";
import type { OrderView } from "@/lib/order-view";
import { RemovedNote, type LineRemoval } from "./line-remove";
import { OrderLines } from "./order-lines";

const render = (node: ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(e) => {
        throw e;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  );
const bike = reservedOrder.rentals[0];
const order: OrderView = {
  ...reservedOrder,
  rentals: [
    {
      ...bike,
      remove: { rentalId: "a", name: "Honda Click", plate: "1AB-123" },
      id: "a",
      lines: bike.lines.map((l, i) =>
        i === 1 ? { ...l, remove: { rentalId: "h", name: "Helmet", plate: null } } : l,
      ),
    },
    { ...bike, id: "b", lines: [] },
  ],
};
const lines = (over: Partial<LineRemoval> = {}, locale: "en" | "th" = "en") =>
  render(
    <OrderLines order={order} removal={{ onRemove: () => {}, leaving: null, pending: false, ...over }} />,
    locale,
  );
const button = (html: string, id: string) =>
  html.match(new RegExp(`<button[^>]*data-testid="line-remove-${id}"[^>]*>`))?.[0] ?? "";

describe("the X at the end of a line", () => {
  it("is a real button of 44 px, named by the line and its plate, in both languages", () => {
    const html = lines();
    expect(button(html, "a")).toContain('type="button"');
    expect(button(html, "a")).toContain("size-11");
    expect(button(html, "a")).toContain('aria-label="Remove Honda Click 1AB-123"');
    expect(button(html, "h")).toContain('aria-label="Remove Helmet"');
    expect(button(lines({}, "th"), "a")).toContain('aria-label="ลบ Honda Click 1AB-123"');
  });

  it("stands only where the order says so, and never without someone to answer it", () => {
    expect(button(lines(), "b")).toBe("");
    expect(render(<OrderLines order={order} />)).not.toContain("line-remove-");
  });

  it("waits while a call is on its way; the line that is leaving is grey, the others are not", () => {
    expect(button(lines(), "a")).not.toContain("aria-disabled=");
    expect(button(lines({ pending: true }), "a")).toContain('aria-disabled="true"');
    const html = lines({ leaving: "a" });
    expect(button(html, "a")).toContain('aria-disabled="true"');
    expect(button(html, "h")).not.toContain("aria-disabled=");
    expect(html.match(/<div class="[^"]*opacity-50[^"]*" aria-busy="true" data-testid="([^"]*)"/)?.[1]).toBe("rental-a");
    expect(lines()).not.toContain("aria-busy");
    expect(lines({ leaving: "h" }).match(/aria-busy="true"/g)).toHaveLength(1);
  });

  it("the note: empty until something was removed, then said by name", () => {
    const note = (name: string | null, locale: "en" | "th" = "en") =>
      render(<RemovedNote name={name} />, locale).replace(/<[^>]+>/g, "");
    expect(note(null)).toBe("");
    expect(note("Honda Click")).toBe("Honda Click removed.");
    expect(note("Honda Click", "th")).toBe("ลบ Honda Click แล้ว");
    expect(render(<RemovedNote name={null} />)).toContain('aria-live="polite"');
  });

  it("a canceled order lists its lines without a red Canceled on each", () => {
    // Without its charge's lines, which are voided and say so themselves.
    const rentals = canceledOrder.rentals.map((r) => ({ ...r, lines: [] }));
    const html = render(<OrderLines order={{ ...canceledOrder, rentals }} />);
    expect(html).toContain('data-stage="canceled"');
    expect(html).not.toContain(`>${en.OrderPage.stage.canceled}<`);
  });
});
