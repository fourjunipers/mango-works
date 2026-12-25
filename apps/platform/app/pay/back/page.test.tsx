/**
 * Where a card page sends the customer (app/pay/back): two fixed sentences.
 * It is open to everybody, so it reads nothing and says nothing back of what
 * was typed; and a signed-out phone gets there without a sign-in.
 */
import { NextRequest } from "next/server";
import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { HELD_PATH, STOPPED_PATH } from "@/lib/payments/card-hold";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "th" }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace?: string) =>
    createTranslator({
      locale: state.locale,
      messages: (state.locale === "en" ? en : th) as typeof en,
      namespace: namespace as never,
    }),
}));
vi.mock("@mango/db/auth/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return { refreshSession: async () => ({ response: NextResponse.next(), signedIn: false }) };
});
const { default: Back } = await import("./page");
const { proxy } = await import("../../../proxy");

const shown = async (search: string) => {
  const typed = Object.fromEntries(new URLSearchParams(search));
  const html = renderToStaticMarkup(await Back({ params: Promise.resolve({}), searchParams: Promise.resolve(typed) }));
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
};
const searchOf = (path: string) => new URL(path, "https://site.test").search;
const HELD = "Your card is ready The deposit is held on your card, not charged. You can close this page.";
const STOPPED =
  "Not finished You left the card page before it was finished. Nothing was charged. The shop can show you the code again.";

beforeEach(() => {
  state.locale = "en";
});

describe("/pay/back", () => {
  it("held, and stopped: the two addresses the card page gets", async () => {
    expect(await shown(searchOf(HELD_PATH))).toBe(HELD);
    expect(await shown(searchOf(STOPPED_PATH))).toBe(STOPPED);
  });

  it("the same words for any address typed, and nothing of it is shown", async () => {
    for (const typed of ["?held&order=1042&amount=5000&name=Anna", "?held=<b>x</b>"]) expect(await shown(typed)).toBe(HELD);
    for (const typed of ["?order=1042", "?HELD", "?stopped=held", "?amount=5000&shop=bsr"])
      expect(await shown(typed)).toBe(STOPPED);
  });

  it("in Thai", async () => {
    state.locale = "th";
    expect(await shown("?held")).toContain("ยังไม่ได้ตัดเงิน");
    expect(await shown("")).not.toMatch(/[a-z]/i);
  });

  it("signed out, nobody is sent to the sign-in page", async () => {
    for (const path of [HELD_PATH, STOPPED_PATH])
      expect((await proxy(new NextRequest(new URL(path, "https://site.test")))).headers.get("location")).toBeNull();
    // Only that one address: whatever else begins with /pay is closed as before.
    for (const path of ["/pay", "/pay/other", "/pay/back/x", "/payroll"])
      expect((await proxy(new NextRequest(new URL(path, "https://site.test")))).headers.get("location")).toMatch(/\/login/);
  });
});
