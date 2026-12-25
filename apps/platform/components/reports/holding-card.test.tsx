/**
 * The Dashboard's canceled orders that still hold money: who gets the card,
 * what it says, and when there is none. The figures are the database's
 * (tests/db/canceled-orders-holding.test.ts).
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { roles } from "@/lib/roles";

const db = vi.hoisted(() => ({
  asked: [] as unknown[],
  answer: { data: null, error: null } as { data: unknown; error: unknown },
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (...call: unknown[]) => {
      db.asked.push(call);
      return db.answer;
    },
  }),
}));
const { HoldingCard, HoldingCardRead } = await import("./holding-card");

const tenant = { id: "t", slug: "bsr" };
const row = (n: number, credit: number, deposits_held: number, customer_name: string | null = null) => ({
  order_id: `order-${n}`,
  order_number: n,
  customer_name,
  credit,
  deposits_held,
});
const answered = (rows: unknown[], count = rows.length) => {
  db.answer = {
    data: { ok: true, currency: "THB", count, totals: { credit: 0, deposits_held: 0 }, rows },
    error: null,
  };
};
const html = (node: ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
const card = async (locale?: "en" | "th") => html(await HoldingCardRead({ tenant }), locale);
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

beforeEach(() => {
  db.asked = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the canceled orders that still hold money", () => {
  it.each(roles.filter((r) => r !== "owner" && r !== "manager"))("%s: no card and no read", (role) => {
    expect(html(<HoldingCard tenant={tenant} role={role} />)).toBe("");
    expect(db.asked).toEqual([]);
  });

  it("the count, each order's money, and the way to the order", async () => {
    answered([row(12, 300000, 500000, "Dao"), row(9, 0, 500000), row(7, 12500, 0)]);
    const markup = await card();
    expect(words(markup)).toBe(
      "Canceled orders that still hold money · 3 Order #12 · Dao ฿5,000.00 deposit · ฿3,000.00 credit Order #9 ฿5,000.00 deposit Order #7 ฿125.00 credit",
    );
    expect(markup).toContain('href="/bsr/orders/order-12"');
    expect(markup).not.toContain("/reports/owed");
    expect(db.asked).toEqual([["canceled_orders_holding", { p_tenant_id: "t" }]]);
    expect(words(await card("th"))).toContain("มัดจำ ฿5,000.00 · เครดิต ฿3,000.00");
  });

  it("none: no card; an app ahead of its database: no card", async () => {
    answered([]);
    expect(await card()).toBe("");
    db.answer = { data: null, error: { code: "PGRST202", message: "x" } };
    expect(await card()).toBe("");
  });

  it("more than the 20 listed: the way to the report with all of them", async () => {
    answered([row(30, 100, 0)], 21);
    expect(await card()).toContain('href="/bsr/reports/owed"');
  });

  it("a read that failed says so, never that there is none", async () => {
    db.answer = { data: null, error: { code: "XX000", message: "x" } };
    const markup = words(await card());
    expect(markup).toContain("This figure could not be read.");
    expect(markup).toContain("Try again");
  });
});
