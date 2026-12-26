/**
 * Settings › Online booking in a real browser (tests/browser-kit.ts): the line
 * under "Take bookings online" says when a booking is confirmed, and follows
 * what the customer pays when booking at once, before Save.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { start, type Kit } from "../../../../tests/browser-kit";

const ENTRY = `
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { NextIntlClientProvider } from "next-intl";
  import en from "@/messages/en.json";
  import th from "@/messages/th.json";
  import { OnlineBookingForm } from "@/app/[tenant]/settings/online-booking/online-booking-form";
  let root;
  window.server = async (name) => { window.calls.push(name); return {}; };
  window.show = (pay, locale) => {
    root?.unmount();
    root = createRoot(document.getElementById("app"));
    const settings = { enabled: true, cancel_text: null, pay, time_between_minutes: 60, locations: [{ id: "l1", name: "Shop", min_notice_hours: 1 }] };
    root.render(h(NextIntlClientProvider, { locale, messages: locale === "th" ? th : en, timeZone: "Asia/Bangkok" },
      h(OnlineBookingForm, { slug: "shop-a", address: "http://localhost/book/shop-a", open: true, settings })));
  };
  window.isReady = true;
`;
let kit: Kit | null = null;
beforeAll(async () => {
  kit = await start(ENTRY, { "./actions": ["saveOnlineBookingAction"] });
  await kit?.open("phone");
}, 120_000);
afterAll(async () => kit?.stop());
beforeEach((context) => {
  if (!kit) context.skip();
});

type Pay = { pay_now: string; pay_share_bp: number | null; can_pay: boolean };
const show = (pay: Pay, locale = "en") =>
  kit!.page.evaluate(([p, l]) => (window as unknown as { show(p: unknown, l: unknown): void }).show(p, l), [pay, locale] as const);
const line = () => kit!.page.locator("#enabled-help").textContent();
const choose = (value: string) => kit!.page.locator(`input[name=pay_now][value=${value}]`).check();
const saves = () => kit!.page.evaluate(() => (window as unknown as { calls: string[] }).calls.length);

const words = {
  en: ["A booking is confirmed at once when a bike is free. You confirm nothing.", "A booking is confirmed once it is paid. You confirm nothing."],
  th: ["ถ้ามีรถว่าง การจองจะยืนยันทันที ร้านไม่ต้องกดยืนยัน", "การจองจะยืนยันเมื่อลูกค้าจ่ายเงินแล้ว ร้านไม่ต้องกดยืนยัน"],
};

it.each(["en", "th"] as const)("follows the choice at once, before Save (%s)", async (locale) => {
  const [free, paid] = words[locale];
  await show({ pay_now: "nothing", pay_share_bp: null, can_pay: true }, locale);
  await expect.poll(line).toBe(free);
  for (const [value, said] of [["share", paid], ["all", paid], ["nothing", free]] as const) {
    await choose(value);
    await expect.poll(line, { message: value }).toBe(said);
  }
  expect(await saves()).toBe(0);
});

it("says it from the start where something is asked already", async () => {
  await show({ pay_now: "all", pay_share_bp: null, can_pay: true });
  await expect.poll(line).toBe(words.en[1]);
  await show({ pay_now: "share", pay_share_bp: 1000, can_pay: true });
  await expect.poll(line).toBe(words.en[1]);
});
