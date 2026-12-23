import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";

/** Which drawer the Dashboard's card is about (Mark, 22 Dec 2026). */
const asked = vi.hoisted(() => [] as unknown[]);
const drawers: Record<string, number> = { patong: 700_000, kata: 300_000 };
vi.mock("@/lib/cash-data", () => ({ getPeople: async () => [] }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (_: string, args: { p_location_id: string }) => {
      asked.push(args);
      return {
        data: {
          ok: true,
          today: "2027-01-08",
          start_date: "2027-01-08",
          timezone: "Asia/Bangkok",
          currency: "THB",
          last_close: null,
          closed_today: false,
          drawer_now: drawers[args.p_location_id],
          figures: {
            cash_in: 0,
            cash_refunds: 0,
            cash_paid_out: 0,
            cash_collected: 0,
            deposit_cash_in: 0,
            deposit_cash_out: 0,
            removed_before: 0,
          },
          rows: [],
        },
        error: null,
      };
    },
  }),
}));
const { CashCard } = await import("./cash-card");

const patong = { id: "patong", name: "Patong" };
const kata = { id: "kata", name: "Kata" };
const card = async (places: (typeof patong)[]) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {await CashCard({
        tenant: { id: "t", slug: "bsr" },
        role: "staff",
        places,
      })}
    </NextIntlClientProvider>,
  );

beforeEach(() => void asked.splice(0));

describe("the Dashboard's cash card", () => {
  it("two locations: the default one's drawer (it comes first), by its name, and no other is asked for", async () => {
    const html = await card([patong, kata]);
    expect(html).toContain("Cash drawer · Patong</h2>");
    expect(html).toContain("฿7,000");
    expect(html).toContain('href="/bsr/cash?place=patong"');
    expect(html).not.toMatch(/Kata|฿3,000|฿10,000/);
    expect(asked).toEqual([{ p_tenant_id: "t", p_location_id: "patong" }]);
  });
  it("one location: no name", async () => {
    const html = await card([patong]);
    expect(html).toContain("Cash drawer</h2>");
    expect(html).not.toContain("Patong");
  });
});
