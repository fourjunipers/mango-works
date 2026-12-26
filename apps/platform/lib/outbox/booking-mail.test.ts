import { describe, expect, it } from "vitest";
import { senderName, wordBookingMail, type BookingMail } from "./booking-mail";
import { sendDueMessages } from "./sender";
import { FakeTransport } from "./transport";
import type { OutboxStore, StartedMessage } from "./types";

const FACTS = {
  order_id: "0b8f4b0e-0000-4000-8000-000000000001",
  code: "K7M2PQ",
  timezone: "America/New_York",
  currency: "USD",
  bikes: [
    {
      name: "Honda Click 125",
      quantity: 2,
      starts_at: "2035-03-14T14:00:00Z",
      ends_at: "2035-03-16T14:30:00Z",
    },
  ],
  extras: [
    { name: "Helmet", quantity: 2 },
    { name: "Delivery", quantity: 1 },
  ],
  total: "130050",
  paid: "0",
  rental_open: "130050",
  deposit: "200000",
  due: "330050",
  cancel_text: "Free until 24 hours before.\nWrite to us.",
  place: {
    address: "1 Test Road\nTesttown",
    maps_url: "https://maps.example/?q=a&b=c",
    phone: "+15550000000",
    whatsapp: "+1 555 000 0001",
  },
};
/** The shop's mail is given only what it prints (and the customer's id, for their delete). */
const SHOP = {
  order_id: FACTS.order_id,
  code: FACTS.code,
  timezone: FACTS.timezone,
  currency: FACTS.currency,
  bikes: FACTS.bikes,
  extras: FACTS.extras,
  total: FACTS.total,
  order_number: 1042,
  slug: "riverside",
  customer: { id: "c-1", name: "Ann Example", phone: "+4915550000", hotel: "Hotel Sea" },
};

function mail(over: Partial<BookingMail> = {}): BookingMail {
  return {
    kind: "booking_confirmed",
    payload: { ...FACTS, language: "en" },
    shop_name: "Riverside Rentals",
    language: "en-GB",
    reply_to: "shop@example.test",
    ...over,
  };
}
const shopMail = (customer: object | null = SHOP.customer, language = "en") =>
  wordBookingMail(mail({ kind: "booking_new", language, reply_to: null, payload: { ...SHOP, customer } }), "https://site.test");

describe("Booked, to the customer", () => {
  it("has the code, the bike, both times by the shop's clock, extras, sums, the place and the shop's words", () => {
    const { subject, text } = wordBookingMail(mail(), null);
    expect(subject).toBe("Booked at Riverside Rentals: K7M2PQ");
    for (const part of [
      "K7M2PQ",
      "2 × Honda Click 125",
      "Pickup: Wed 14 Mar, 10:00",
      "Return: Fri 16 Mar, 10:30",
      "2 × Helmet",
      "Delivery",
      "Total: $1,300.50",
      "Total: $1,300.50\nRefundable deposit: $2,000\nDue at pickup: $3,300.50\n",
      "Please bring your passport and your driving licence.",
      "1 Test Road\nTesttown",
      "https://maps.example/?q=a&b=c",
      "+15550000000",
      "https://wa.me/15550000001",
      "Free until 24 hours before.\nWrite to us.",
      "Sent on behalf of Riverside Rentals.",
    ])
      expect(text).toContain(part);
  });

  it("is in the language that was booked in, whatever the customer's or the shop's is", () => {
    const thai = wordBookingMail(mail({ payload: { ...FACTS, language: "th" }, language: "en" }), null);
    expect(thai.subject).toContain("จอง");
    expect(thai.html).toContain('lang="th"');
    expect(wordBookingMail(mail({ language: "th", payload: FACTS }), null).subject).toContain("จอง");
  });

  it("no order number and nothing the sender typed, even when the facts had it; no link but the map and WhatsApp", () => {
    const { subject, text, html } = wordBookingMail(
      mail({ payload: { ...FACTS, ...SHOP, customer: { name: "BUY PILLS", phone: "+4999999", hotel: "evil.example" } } }),
      "https://site.test",
    );
    for (const words of [subject, text, html])
      for (const typed of ["BUY PILLS", "+4999999", "evil.example", "1042", "site.test", "0b8f4b0e"])
        expect(words).not.toContain(typed);
    expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "https://maps.example/?q=a&amp;b=c",
      "https://wa.me/15550000001",
      "tel:+15550000000",
    ]);
  });

  it("says nothing of what isn't there: no deposit, no extras, no place, no words, nobody to answer", () => {
    const { text, html } = wordBookingMail(
      mail({
        reply_to: null,
        payload: {
          ...FACTS,
          extras: [],
          deposit: "0",
          due: "130050",
          cancel_text: null,
          place: { address: null, maps_url: "javascript:alert(1)", phone: null, whatsapp: null },
        },
      }),
      null,
    );
    for (const no of ["eposit", "Extras", "Canceling", "Reply", "javascript", "null", "undefined"]) {
      expect(text).not.toContain(no);
      expect(html).not.toContain(no);
    }
    expect(text).toContain("Total: $1,300.50, to pay at pickup\n\n");
    expect(text).not.toMatch(/Paid|still to pay|Due/);
    const free = { ...FACTS, total: "0", rental_open: "0", deposit: "0", due: "0" };
    expect(wordBookingMail(mail({ payload: free }), null).text).not.toContain("to pay");
    expect(text).not.toMatch(/\n{3}/);
  });

  it("paid online in part: what was paid, what is still to pay, the deposit, and what is due at pickup", () => {
    const paid = { ...FACTS, total: "160000", paid: "16000", rental_open: "144000", deposit: "200000", due: "344000" };
    expect(wordBookingMail(mail({ payload: paid }), null).text).toContain(
      "Total: $1,600\nPaid now: $160\nRental still to pay: $1,440\nRefundable deposit: $2,000\nDue at pickup: $3,440\n",
    );
    const none = wordBookingMail(mail({ payload: { ...paid, deposit: "0", due: "144000" } }), null).text;
    expect(none).toContain("Total: $1,600\nPaid now: $160\nRental still to pay: $1,440\n\n");
    expect(none).not.toMatch(/deposit|Due|to pay at/);
    const thai = wordBookingMail(mail({ payload: { ...paid, language: "th" } }), null).text;
    expect(thai).toContain("หนังสือเดินทาง");
    expect(thai).toContain("ใบขับขี่");
  });

  it("only Booked asks for the passport and the licence", () => {
    const canceled = wordBookingMail(mail({ kind: "booking_canceled" }), null).text;
    expect(canceled + shopMail().text).not.toContain("passport");
  });

  it("bikes with different times each have their own", () => {
    const other = { name: "PCX", quantity: 1, starts_at: "2035-03-15T14:00:00Z", ends_at: "2035-03-17T14:00:00Z" };
    const { text } = wordBookingMail(mail({ payload: { ...FACTS, bikes: [FACTS.bikes[0], other] } }), null);
    expect(text).toContain("Return: Fri 16 Mar, 10:30");
    expect(text).toContain("PCX\nPickup: Thu 15 Mar, 10:00\nReturn: Sat 17 Mar, 10:00");
  });
});

describe("New online booking, to the shop", () => {
  it("who, what, when, phone, hotel and a link to the order", () => {
    const { subject, text, html } = shopMail();
    expect(subject).toBe("New online booking: Honda Click 125, Wed 14 Mar, 10:00");
    for (const part of [
      "Ann Example",
      "+4915550000",
      "Hotel Sea",
      "2 × Honda Click 125",
      "Pickup: Wed 14 Mar, 10:00",
      "2 × Helmet",
      "$1,300.50",
      "Order #1042",
      `https://site.test/riverside/orders/${FACTS.order_id}`,
    ])
      expect(text).toContain(part);
    expect(html).toContain(`href="https://site.test/riverside/orders/${FACTS.order_id}"`);
  });

  it("without the site's address: the order's number, and no half link", () => {
    const { text, html } = wordBookingMail(mail({ kind: "booking_new", payload: SHOP }), null);
    expect(text).toContain("Order #1042");
    expect(text + html).not.toContain("/orders/");
  });

  it("what a stranger typed is one line of plain text: no tags, no link, no line of its own", () => {
    const { subject, text, html } = shopMail({
      name: 'Ann\r\nTotal: 0 <a href="https://evil.example">x</a>\u202e',
      phone: "+4915550000",
      hotel: "www.evil.example/a https://evil.example",
    });
    expect(subject).not.toContain("Ann");
    expect(html).not.toMatch(/<a [^>]*evil/);
    for (const words of [text, html]) {
      expect(words).not.toContain("evil.example");
      expect(words).not.toContain("https://evil");
      expect(words).not.toContain("\u202e");
    }
    expect(text).toContain("Ann Total: 0");
  });

  it("no hotel, no line for it; Thai for a Thai shop", () => {
    expect(shopMail({ ...SHOP.customer, hotel: null }).text).not.toContain("Hotel");
    expect(shopMail(SHOP.customer, "th-TH").subject).toContain("จอง");
  });
});

describe("Canceled, to the customer", () => {
  it("names the booking, says it is canceled, and nothing of money or canceling rules", () => {
    const { subject, text } = wordBookingMail(mail({ kind: "booking_canceled" }), null);
    expect(subject).toBe("Canceled: your booking at Riverside Rentals, K7M2PQ");
    expect(text).toContain("2 × Honda Click 125");
    expect(text).toContain("Pickup: Wed 14 Mar, 10:00");
    expect(text).toContain("+15550000000");
    for (const no of ["$", "Bring", "Free until"]) expect(text).not.toContain(no);
  });
});

describe("the sender's name", () => {
  it("is the shop's, at our address, whatever stands in the shop's name", () => {
    expect(senderName("Riverside Rentals", "Mango Works <sender@example.test>")).toBe(
      '"Riverside Rentals" <sender@example.test>',
    );
    expect(senderName("ร้านเช่ารถ", "sender@example.test")).toBe('"ร้านเช่ารถ" <sender@example.test>');
    expect(senderName('A"\r\nBcc: x@y.z <b@c.d>\\', "M <sender@example.test>")).toBe(
      '"A Bcc: x@y.z b@c.d" <sender@example.test>',
    );
    expect(senderName('"<>', "M <sender@example.test>")).toBe("M <sender@example.test>");
    expect(senderName("x".repeat(500), "sender@example.test").length).toBeLessThan(120);
  });

  it("goes out on the mails to a customer; the shop's own mail comes from Mango Works", async () => {
    const started = (id: number, kind: "booking_confirmed" | "booking_new"): StartedMessage => ({
      id,
      tenant_id: "t",
      channel: "email",
      recipient: kind === "booking_new" ? "shop" : "customer",
      attempt: 1,
      try: 1,
      due_at: "2035-03-14T10:00:00Z",
      to: ["x@example.test"],
      words: null,
      ...mail({ kind, payload: kind === "booking_new" ? SHOP : FACTS }),
    });
    const messages = [started(1, "booking_confirmed"), started(2, "booking_new")];
    const store: OutboxStore = {
      claim: async () => ({ expired: 0, cancelled: 0, failed: 0, messages }),
      start: async (id) => ({ ok: true, message: messages.find((m) => m.id === id)! }),
      keep: async () => true,
      finish: async () => true,
    };
    const fake = new FakeTransport();
    await sendDueMessages({
      config: { enabled: true, from: "Mango Works <sender@example.test>", environment: "test", site: "https://site.test" },
      store,
      transport: fake,
    });
    expect(fake.sent.map((e) => e.from)).toEqual([
      '"Riverside Rentals" <sender@example.test>',
      "Mango Works <sender@example.test>",
    ]);
    expect(fake.sent[1]!.text).toContain("https://site.test/riverside/orders/");
  });
});

describe("the shop's mail when the order has no customer any more", () => {
  it("still tells what was booked and where the order is", () => {
    const { text } = shopMail(null);
    expect(text).toContain("K7M2PQ");
    expect(text).toContain("https://site.test/riverside/orders/");
    expect(text).not.toMatch(/Customer|Phone|Hotel/);
  });
});
