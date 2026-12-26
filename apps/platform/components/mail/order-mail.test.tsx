/** "Send by email", what was sent, and the red line for a returned email (rendered to HTML). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/app/[tenant]/orders/[id]/mail-actions", () => ({ sendOrderMail: vi.fn() }));
import type { OrderMails, OrderMessage } from "@/lib/order-mail";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { LateMailLine, MailTop, OrderMailProvider, OrderMessages, SendByEmail, SendForm, said } from "./order-mail";
import { ShopMailReturned } from "./shop-mail";

const at = "2035-03-25T03:05:00Z";
const mails = (over: Partial<OrderMails> = {}): OrderMails => ({
  email: "renter@example.test", returned: null, reply: true, offers: [], messages: [], ...over,
});
const offer = (over = {}) =>
  ({ key: "paper:1", kind: "paper", refused: null, state: "offer", ...over }) as OrderMails["offers"][number];
const html = (node: ReactNode, given: OrderMails | null, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC"
      onError={(error) => { throw error; }}>
      <OrderMailProvider slug="s" orderId="o" timeZone="Asia/Bangkok" mails={given}>{node}</OrderMailProvider>
    </NextIntlClientProvider>,
  );
const button = <SendByEmail mailKey="paper:1" what="Receipt RC-1" />;

describe("Send by email", () => {
  it("isn't there while sending is off, for a paper that can't go, or outside an order", () => {
    expect(html(button, null)).toBe("");
    expect(html(button, mails())).toBe("");
    expect(renderToStaticMarkup(button)).toBe("");
  });
  it("is one button with what it is about in its name", () => {
    const out = html(button, mails({ offers: [offer()] }));
    expect(out).toContain("Send by email");
    expect(out).toContain("Receipt RC-1");
  });
  it("says where it stands: waiting has no button; sent has its time and Send again", () => {
    expect(html(button, mails({ offers: [offer({ state: "waiting", at, last: 1 })] }))).not.toContain("<button");
    const sent = html(button, mails({ offers: [offer({ state: "sent", at, last: 1 })] }));
    expect(sent).toContain("10:05");
    expect(sent).toContain("Send again");
    expect(html(button, mails({ offers: [offer({ state: "returned", at, last: 1 })] }))).toContain("text-destructive");
  });
  it("made for another customer: says so, no button", () => {
    const out = html(button, mails({ offers: [offer({ refused: "other_customer" })] }));
    expect(out).not.toContain("<button");
    expect(out).toContain("another customer");
  });
});

describe("before the press", () => {
  const form = (over: Partial<OrderMails> = {}, o = {}, kind = "paper", locale: "en" | "th" = "en") =>
    html(<SendForm slug="s" orderId="o" timeZone="Asia/Bangkok" mails={mails(over)} offer={offer({ kind, ...o })} onDone={() => {}} />, mails(), locale);
  it("shows the whole address, large", () => {
    expect(form()).toMatch(/text-xl[^>]*>renter@example\.test</);
  });
  it("without an address, or without one of the shop's for the answer, nothing can be sent", () => {
    expect(form({ email: null })).not.toContain('type="submit"');
    const none = form({ reply: false });
    expect(none).not.toContain('type="submit"');
    expect(none).toContain('href="/s/locations"');
  });
  it("one that may have arrived, went, or came back: says it before the button", () => {
    expect(form({}, { state: "unclear", at })).toContain("twice");
    expect(form({}, { state: "sent", at })).toContain("10:05");
    expect(form({ returned: "returned" })).toContain("came back");
  });
  it("the agreement: check the address, and no word of a passport, which isn't in the email", () => {
    expect(form({}, {}, "agreement")).toContain("Check the address well.");
    expect(form({}, {}, "agreement")).not.toMatch(/passport/i);
    expect(form()).not.toContain("Check the address well.");
  });
  it("in Thai", () => {
    const thai = form({}, { state: "unclear", at }, "agreement", "th");
    expect(thai).toContain("กรุณาตรวจอีเมลให้ดี");
    expect(thai).not.toContain("หนังสือเดินทาง");
  });
});

it("every refusal of send_order_mail() has words of its own, in both languages", () => {
  const sql = readFileSync(join(process.cwd(), "../../supabase/migrations/20270101004070_platform_order_mails.sql"), "utf8");
  const body = sql.split("create function platform.send_order_mail(")[1]!.split("$function$;")[0]!;
  const reasons = new Set([...body.matchAll(/'reason', '(\w+)'/g)].map((m) => m[1]!));
  for (const reason of ["other_customer", "to_check", "no_reply_address", "no_email", "too_many_today"]) reasons.add(reason);
  // No such order, or no request at all: "It could not be sent" is right.
  reasons.delete("not_found");
  reasons.delete("invalid_request");
  for (const reason of reasons) {
    expect(said, reason).toContain(reason);
    for (const words of [en, th]) expect(words.OrderMail.refusal).toHaveProperty(reason);
  }
  expect(en.OrderMail.refusal.too_many_today).toBe("Too many emails today. Try again tomorrow.");
  expect(en.OrderActions.refusal.too_many_today).toBe(en.OrderMail.refusal.too_many_today);
});

describe("the shop's own address sent an email back", () => {
  const line = (mail: Parameters<typeof ShopMailReturned>[0]["mail"], locale: "en" | "th" = "en") => html(<ShopMailReturned slug="s" mail={mail} />, null, locale);
  it("one red line with the address and where to change it; else nothing", () => {
    expect(line(null)).toBe("");
    const out = line({ to: ["shop@example.test"], why: "returned" });
    for (const part of ["text-destructive", "shop@example.test", 'href="/s/locations"']) expect(out).toContain(part);
    expect(line({ to: ["a@example.test", "b@example.test"], why: "complained" }, "th")).toContain("a@example.test, b@example.test");
  });
});

const message = (over: Partial<OrderMessage> = {}): OrderMessage => ({
  id: 1, kind: "paper", recipient: "customer", name: "Ann", to: "renter@example.test", code: "RC-1", paper: "RC", state: "sent",
  canceled: false, instead: null, returned_why: null, why: null, at, sent_at: at, subject: "Your receipt", text: "Hello,\n\nThank you", ...over,
});
describe("Messages", () => {
  it("nothing sent: no line at all", () => expect(html(<OrderMessages />, mails())).toBe(""));
  it("folded, with what, to whom, when, how it stands and the text as sent", () => {
    const out = html(<OrderMessages />, mails({ messages: [message()] }));
    expect(out).toMatch(/^<section[^>]*>?<details|<details/);
    expect(out).not.toMatch(/<details[^>]* open/);
    for (const part of ["Receipt", "RC-1", "renter@example.test", "10:05", "Sent", "Your receipt", "Thank you"])
      expect(out).toContain(part);
  });
  it("an address the customer has no longer isn't invented; the shop's own says so", () => {
    expect(html(<OrderMessages />, mails({ messages: [message({ to: null })] }))).toContain("Ann, at an earlier address");
    expect(html(<OrderMessages />, mails({ messages: [message({ kind: "overdue_staff", recipient: "shop", to: null, name: null })] }))).toContain("Your shop");
    expect(html(<OrderMessages />, mails({ messages: [message({ to: null, name: null, subject: null, text: null })] }))).toContain("deleted customer");
  });
  it("a paper canceled since: said, and open with Send for the right one until that is sent", () => {
    const instead = { key: "paper:2", kind: "RC" as const, code: "RC-2" };
    expect(html(<OrderMessages />, mails({ messages: [message()] }))).not.toContain("Canceled since");
    const alone = html(<OrderMessages />, mails({ messages: [message({ canceled: true })] }));
    expect(alone).toContain("Canceled since");
    expect(alone).not.toContain("send-by-email");
    const now = (state: string) => html(<OrderMessages />, mails({ messages: [message({ canceled: true, instead })], offers: [offer({ key: "paper:2", state, at, last: 5 })] }));
    const out = now("offer");
    expect(out).toMatch(/<details[^>]* open/);
    for (const part of ["Canceled since", "RC-2", "Send by email"]) expect(out).toContain(part);
    expect(now("sent")).not.toMatch(/<details[^>]* open/);
  });
  it.each([["en", "Withdrawn since"], ["th", "ถูกยกเลิกหลังจากส่ง"]] as const)("a signed agreement withdrawn since: said, with nothing to send in its place (%s)", (locale, word) => {
    const out = html(<OrderMessages />, mails({ messages: [message({ kind: "agreement", paper: null, code: null, canceled: true })] }), locale);
    expect(out).toContain(word);
    expect(out).not.toContain("Canceled since");
    expect(out).not.toContain("send-by-email");
  });
  it.each(["en", "th"] as const)("every kind and state has its words (%s)", (locale) => {
    for (const kind of ["end_of_rental", "overdue_staff", "overdue_customer", "booking_confirmed", "booking_new", "booking_canceled", "paper", "agreement"] as const)
      for (const state of ["waiting", "sent", "returned", "unclear", "not_sent"] as const)
        for (const why of [null, "address_changed", "address_returned", "something else"])
          expect(html(<OrderMessages />, mails({ messages: [message({ kind, paper: null, state, why, returned_why: state === "returned" ? "complained" : null })] }), locale)).not.toContain("OrderMail.");
  });
});

describe("at the top of the order", () => {
  it("red while the customer's address is one that sent an email back", () => {
    expect(html(<MailTop />, mails())).toBe("");
    const out = html(<MailTop />, mails({ returned: "returned" }));
    expect(out).toContain("text-destructive");
    expect(out).toContain("renter@example.test");
    expect(html(<MailTop />, mails({ returned: "complained" }))).toContain("spam");
  });
  it("a late rental: one line with Send", () => {
    const late = offer({ key: "overdue_customer:1", kind: "overdue_customer" });
    expect(html(<LateMailLine />, mails({ offers: [offer()] }))).toBe("");
    expect(html(<LateMailLine />, mails({ offers: [late] }))).toContain("Send by email");
  });
});
