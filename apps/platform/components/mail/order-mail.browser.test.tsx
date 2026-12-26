/**
 * The emails of an order in a real browser, by themselves, with made-up
 * answers of our server (tests/browser-kit.ts): what a press sends, that one
 * window sends once, and that all of it fits a phone. MAIL_SHOTS=<folder>
 * keeps pictures in both languages.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
// Both come with @tailwindcss/turbopack, which builds the app's own styles.
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { LateMail, OrderMails } from "@/lib/order-mail";
import { start, type Kit } from "../../tests/browser-kit";

const ENTRY = `
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { NextIntlClientProvider } from "next-intl";
  import en from "@/messages/en.json";
  import th from "@/messages/th.json";
  import { LateMailLine, MailTop, OrderMailProvider, OrderMessages, SendByEmail } from "@/components/mail/order-mail";
  import { LateMails } from "@/components/mail/late-mails";
  import { ShopMailReturned } from "@/components/mail/shop-mail";
  const Order = ({ mails, keys }) => h(OrderMailProvider, { slug: "shop-a", orderId: "o1", timeZone: "Asia/Bangkok", mails },
    h(MailTop), h(LateMailLine), keys.map(([key, what]) => h("p", { key, className: "mb-2 text-sm" }, what, " ", h(SendByEmail, { mailKey: key, what }))), h(OrderMessages));
  let root;
  window.server = async (name, args) => {
    window.calls.push([name, args]);
    await new Promise((done) => setTimeout(done, 200));
    return window.replies;
  };
  window.show = (kind, props, replies, locale) => {
    root?.unmount();
    window.refreshed = 0; window.calls = []; window.replies = replies;
    root = createRoot(document.getElementById("app"));
    root.render(h(NextIntlClientProvider, { locale, messages: locale === "th" ? th : en, timeZone: "Asia/Bangkok" },
      h("main", { className: "bg-background p-4 text-foreground" }, h({ late: LateMails, shop: ShopMailReturned, order: Order }[kind], props))));
  };
  window.isReady = true;
`;
/** The app's stylesheet, as its build makes it, for the components' classes. */
async function styles() {
  const base = join(process.cwd(), "app");
  const made = await compile(readFileSync(join(base, "globals.css"), "utf8"), { base, onDependency: () => {} });
  const scanner = new Scanner({ sources: [{ base: join(process.cwd(), "components"), pattern: "**/*.tsx", negated: false }] });
  return made.build(scanner.scan());
}

let kit: Kit | null = null;
beforeAll(async () => {
  kit = await start(ENTRY, { "[id]/mail-actions": ["sendOrderMail"] });
  if (!kit) return;
  const page = await kit.open("phone");
  await page.addStyleTag({ content: await styles() });
}, 120_000);
afterAll(async () => kit?.stop(), 60_000);
beforeEach((context) => {
  if (!kit) context.skip();
});

const page = () => kit!.page;
const show = (kind: string, props: object, replies: object = { ok: true }, locale = "en") =>
  page().evaluate(
    ([k, p, r, l]) => (window as unknown as { show(...a: unknown[]): void }).show(k, p, r, l),
    [kind, props, replies, locale] as const,
  );
const calls = () => page().evaluate(() => (window as unknown as { calls: unknown[] }).calls);
const fits = async () => {
  expect(await page().evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(
    await page().evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("main a, main button, main summary, [role=dialog] button")]
        .filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 43.5)
        .map((e) => `${e.textContent} ${e.getBoundingClientRect().height}`),
    ),
    "44 px targets",
  ).toEqual([]);
};
const LONG = "a.very.long.address.of.somebody.who.travels@mail.example.test";
const at = "2035-03-25T03:05:00Z";
const mails = (over: Partial<OrderMails> = {}): OrderMails => ({
  email: LONG, returned: null, reply: true, messages: [],
  offers: [{ key: "paper:1", kind: "paper", refused: null, state: "offer" }],
  ...over,
});
const keys = [["paper:1", "Receipt RC-2035-00007"]];
const picture = async (name: string, kind: string, props: object, then?: () => Promise<void>) => {
  const folder = process.env.MAIL_SHOTS;
  for (const locale of ["en", "th"]) {
    await show(kind, props, { ok: true }, locale);
    await page().locator("main").waitFor();
    await then?.();
    // The window slides in.
    await page().waitForTimeout(400);
    await fits();
    if (!folder) continue;
    mkdirSync(folder, { recursive: true });
    await page().screenshot({ path: join(folder, `${name}-${locale}.png`), fullPage: true });
  }
};
const openWindow = async () => {
  await page().getByTestId("send-by-email").getByRole("button").first().click();
  await page().getByTestId("send-form").waitFor();
};

it("one window sends once, to the address it shows, and closes", async () => {
  await show("order", { mails: mails(), keys });
  await openWindow();
  expect(await page().getByTestId("send-to").innerText()).toBe(LONG);
  await page().getByTestId("send-form").locator("[type=submit]").dblclick();
  await expect.poll(() => page().getByTestId("send-form").count()).toBe(0);
  expect(await calls()).toEqual([
    ["sendOrderMail", [{ slug: "shop-a", orderId: "o1" }, { key: "paper:1", email: LONG, last: null, again: false }]],
  ]);
});

it("the address changed meanwhile: says so, stays open and reads the order again", async () => {
  await show("order", { mails: mails(), keys }, { ok: false, reason: "email_changed" });
  await openWindow();
  await page().getByTestId("send-form").locator("[type=submit]").click();
  await page().getByTestId("send-form").getByRole("alert").waitFor();
  await expect.poll(() => page().evaluate(() => (window as unknown as { refreshed: number }).refreshed)).toBe(1);
});

it("fits a phone: the button, the window, the question, the messages, the red line", async () => {
  await picture("1-paper-button", "order", { mails: mails(), keys });
  await picture("2-window", "order", { mails: mails(), keys }, openWindow);
  const offers: OrderMails["offers"] = [{ key: "paper:1", kind: "paper", refused: null, state: "unclear", at, last: 3 }];
  await picture("3-may-have-been-sent", "order", { mails: mails({ offers }), keys }, openWindow);
  const agreement: OrderMails["offers"] = [{ key: "paper:1", kind: "agreement", refused: null, state: "offer" }];
  await picture("4-agreement-window", "order", { mails: mails({ offers: agreement }), keys: [["paper:1", "Agreement 12"]] }, openWindow);
  const message = {
    recipient: "customer" as const, name: "Anna Example", to: LONG, code: "RC-2035-00007", paper: "RC" as const, canceled: false, instead: null, why: null, at, sent_at: at,
    subject: "Your receipt RC-2035-00007 from Riverside Rentals",
    text: "Hello,\n\nThank you for your payment of THB 1,500 on 24 Mar 2035. Your receipt is attached.\n\nOrder #1042",
  };
  await picture("5-messages-and-returned", "order", {
    keys,
    mails: mails({
      returned: "returned",
      offers: [
        { key: "paper:1", kind: "paper", refused: null, state: "returned", at, last: 3 },
        { key: "late:1", kind: "end_of_rental", refused: null, state: "offer" },
      ],
      messages: [
        { ...message, id: 3, kind: "paper", state: "returned", returned_why: "returned" },
        { ...message, id: 2, kind: "end_of_rental", code: null, paper: null, state: "sent", returned_why: null },
      ],
    }),
  }, async () => {
    await page().getByTestId("order-messages").locator("summary").first().click();
    await page().getByTestId("order-messages").locator("li summary").first().click();
  });
}, 60_000);

it("fits a phone: a paper canceled since, opened by itself, with Send for the right one", async () => {
  const props = {
    keys: [],
    mails: mails({
      offers: [{ key: "paper:2", kind: "paper", refused: null, state: "offer" }],
      messages: [{
        id: 1, kind: "paper", recipient: "customer", name: "Anna Example", to: LONG, code: "RC-2035-00007", paper: "RC", state: "sent",
        canceled: true, instead: { key: "paper:2", kind: "RC", code: "RC-2035-00008" }, returned_why: null, why: null, at, sent_at: at,
        subject: "Your receipt RC-2035-00007 from Riverside Rentals", text: "Hello,",
      }],
    }),
  };
  await picture("7-canceled-since", "order", props);
  await show("order", props);
  await openWindow();
  await page().getByTestId("send-form").locator("[type=submit]").click();
  await expect.poll(calls).toMatchObject([["sendOrderMail", [{}, { key: "paper:2" }]]]);
}, 60_000);

it("fits a phone: the Dashboard's red line about the shop's own address", async () => {
  await picture("8-dashboard-shop-address", "shop", { slug: "shop-a", mail: { to: ["a.long.shop.address@riverside.example.test"], why: "returned" } });
}, 60_000);

it("fits a phone: the Dashboard's list of late rentals", async () => {
  const late = {
    email: LONG, returned: null, reply: true, order_id: "o1", timezone: "Asia/Bangkok", state: "offer",
    rentals: [{ product_name: "Honda Click 125i", plate: "1กข 1234" }],
  } as unknown as LateMail;
  await picture("6-dashboard-late", "late", {
    slug: "shop-a",
    mails: [
      { ...late, key: "e:1", kind: "end_of_rental", order_number: 1042, name: "Anna Example", days: null },
      { ...late, key: "o:1", kind: "overdue_customer", order_id: "o2", order_number: 1031, name: "Ben Example", days: 3 },
    ],
  });
}, 60_000);
