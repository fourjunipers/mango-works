/**
 * The mails of a booking on the shop's page (/book/<shop>): "Booked" and
 * "Canceled" to the customer, "New online booking" to the shop. Each is made
 * once, as blocks, and drawn twice, as plain text and as HTML for a phone, so
 * the two always say the same.
 *
 * WHAT A STRANGER TYPED. Anybody can type anybody's address on the page, so a
 * mail to a customer holds nothing that was typed there: no name, no phone,
 * no hotel, whatever the facts have. The shop's own mail needs them: each is
 * put on one line, without control characters, and written so that no mail
 * program makes a link of it (`typed()`).
 */
import { createTranslator } from "next-intl";
import { toWallClock } from "@mango/core/zoned";
import { pageMoney, pageTime } from "@/lib/booking-page-words";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import type { StartedMessage } from "./types";

export const bookingMailKinds = ["booking_confirmed", "booking_new", "booking_canceled"] as const;
type BookingMailKind = (typeof bookingMailKinds)[number];
export type BookingMail = Pick<StartedMessage, "shop_name" | "language" | "reply_to" | "payload"> & {
  kind: BookingMailKind;
};
export const isBookingMail = <T extends { kind: string }>(message: T): message is T & { kind: BookingMailKind } =>
  (bookingMailKinds as readonly string[]).includes(message.kind);

type Bikes = { name: string; quantity: number; starts_at: string; ends_at: string };
/** What platform_private.booking_mail_facts() answers (migration 20270101003910). */
type Facts = {
  order_id: string;
  /** The language the customer booked in. */
  language?: string | null;
  code: string;
  timezone: string;
  currency: string;
  bikes: Bikes[];
  extras: { name: string; quantity: number }[];
  total: string;
  /** From here to `place`: only in "Booked". Of the rental: paid already, and still to pay. */
  paid: string;
  rental_open: string;
  /** What is still to pay for the deposit (the deposit rule), and both together. */
  deposit: string;
  due: string;
  cancel_text: string | null;
  /** Not in the shop's. */
  place: { address: string | null; maps_url: string | null; phone: string | null; whatsapp: string | null };
  /** The shop's mail alone. */
  order_number?: number;
  slug?: string;
  /** Null when the order has no customer any more. `id`: for their delete, never printed. */
  customer?: { id: string; name: string; phone: string | null; hotel: string | null } | null;
};

type Block =
  | { kind: "text"; lines: string[] }
  | { kind: "strong"; lines: string[] }
  | { kind: "code"; label: string; code: string }
  | { kind: "part"; title: string; lines: string[] }
  | { kind: "links"; links: { label: string; href: string; shown: string }[] };

const messages = { en, th } as const;

export function wordBookingMail(
  message: BookingMail,
  /** The app's own address, for the link to the order; null: no link. */
  site: string | null,
): { subject: string; text: string; html: string } {
  const facts = message.payload as unknown as Facts;
  const toShop = message.kind === "booking_new";
  const tag = (toShop ? null : facts.language) || message.language || "";
  const language = /^th(-|$)/i.test(tag) ? "th" : "en";
  const t = createTranslator({ locale: language, messages: messages[language], namespace: "Emails.booking" });
  const shop = message.shop_name;
  const code = facts.code;
  const when = (iso: string) =>
    pageTime(new Date(toWallClock(new Date(iso), facts.timezone)).toISOString().slice(0, 16), language);
  const money = (minor: string) => pageMoney(minor, facts.currency, language);
  const counted = ({ name, quantity }: { name: string; quantity: number }) =>
    quantity > 1 ? `${quantity} × ${name}` : name;

  const bikes: Block[] = facts.bikes.map((bike) => ({
    kind: "strong",
    lines: [counted(bike), t("pickup", { when: when(bike.starts_at) }), t("return", { when: when(bike.ends_at) })],
  }));
  const part = (title: string, lines: string[]): Block[] => (lines.length ? [{ kind: "part", title, lines }] : []);
  const extras = part(t("extras"), facts.extras.map(counted));
  const { place } = facts;

  const contact = (withMap: boolean): Block[] => {
    const digits = place.whatsapp?.replace(/\D/g, "");
    const map = withMap ? webAddress(place.maps_url) : null;
    const links = [
      ...(map ? [{ label: t("map"), href: map, shown: map }] : []),
      ...(digits ? [{ label: "WhatsApp", href: `https://wa.me/${digits}`, shown: `https://wa.me/${digits}` }] : []),
      ...(place.phone ? [callable(t("phone"), place.phone)] : []),
    ];
    return [
      ...(withMap && place.address ? part(t("where"), [place.address]) : []),
      ...(links.length ? [{ kind: "links" as const, links }] : []),
    ];
  };
  const last: Block[] = [
    ...(message.reply_to ? [{ kind: "text" as const, lines: [t("reply")] }] : []),
    { kind: "text", lines: [t("footer", { shop })] },
  ];

  switch (message.kind) {
    case "booking_confirmed":
      return draw(language, t("confirmed.subject", { shop, code }), t("confirmed.title", { shop }), [
        { kind: "code", label: t("code"), code },
        ...bikes,
        { kind: "text", lines: [t("shopTime")] },
        ...extras,
        {
          kind: "strong",
          lines: [
            t(facts.paid === "0" && facts.deposit === "0" && facts.rental_open !== "0" ? "totalAtPickup" : "total", {
              amount: money(facts.total),
            }),
            ...(facts.paid === "0"
              ? []
              : [t("paid", { amount: money(facts.paid) }), t("rental", { amount: money(facts.rental_open) })]),
            ...(facts.deposit === "0"
              ? []
              : [t("deposit", { amount: money(facts.deposit) }), t("due", { amount: money(facts.due) })]),
          ],
        },
        { kind: "text", lines: [t("documents")] },
        ...contact(true),
        ...part(t("canceling"), facts.cancel_text ? [facts.cancel_text] : []),
        { kind: "text", lines: [t("notYou")] },
        ...last,
      ]);
    case "booking_canceled":
      return draw(language, t("canceled.subject", { shop, code }), t("canceled.title", { shop }), [
        { kind: "code", label: t("code"), code },
        ...bikes,
        { kind: "text", lines: [t("canceled.questions")] },
        ...contact(false),
        ...last,
      ]);
    case "booking_new": {
      const name = typed(facts.customer?.name);
      const phone = facts.customer?.phone ?? "";
      const hotel = typed(facts.customer?.hotel);
      const order = t("new.order", { number: facts.order_number! });
      const href = site ? `${site}/${facts.slug}/orders/${facts.order_id}` : null;
      const first = facts.bikes[0]!;
      return draw(
        language,
        t("new.subject", { bike: first.name, when: when(first.starts_at) }),
        t("new.title"),
        [
          { kind: "code", label: t("new.code"), code },
          ...bikes,
          ...extras,
          { kind: "text", lines: [t("total", { amount: money(facts.total) })] },
          ...part(t("new.customer"), name ? [name] : []),
          ...(phone
            ? [{ kind: "links" as const, links: [callable(t("phone"), typed(phone))] }]
            : []),
          ...part(t("new.hotel"), hotel ? [hotel] : []),
          href
            ? { kind: "links", links: [{ label: order, href, shown: href }] }
            : { kind: "text", lines: [order] },
        ],
      );
    }
  }
}

const callable = (label: string, phone: string) => ({ label, href: `tel:${phone.replace(/[^+\d]/g, "")}`, shown: phone });

/** The shop's map link, only when it is a web address. */
function webAddress(value: string | null): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Control and invisible characters, line breaks included, as one space. */
const oneLine = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim();

/** What a stranger typed: one line, and nothing in it that a mail program links. */
const typed = (text: string | null | undefined) =>
  oneLine(text ?? "")
    .replaceAll("://", ": //")
    .replace(/\.(?=\S)/g, ". ");

/**
 * `"Riverside Rentals" <sender@…>`: the shop's name at our own address
 * (EMAIL_FROM), so that a customer sees who writes. What would end the name
 * or begin another line is taken out; without a name left it is EMAIL_FROM.
 */
export function senderName(shop: string, from: string): string {
  const address = /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from;
  const name = Array.from(oneLine(shop.replace(/["<>\\]/g, "")))
    .slice(0, 60)
    .join("")
    .trim();
  return name ? `"${name}" <${address.trim()}>` : from;
}

// --------------------------------------------------------------------- drawing

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replace(/\r?\n/g, "<br>");

function draw(language: string, subject: string, title: string, blocks: Block[]) {
  const text = blocks.map((block) => {
    switch (block.kind) {
      case "text":
      case "strong":
        return block.lines.join("\n");
      case "code":
        return `${block.label}: ${block.code}`;
      case "part":
        return [`${block.title}:`, ...block.lines].join("\n");
      case "links":
        return block.links.map((link) => `${link.label}: ${link.shown}`).join("\n");
    }
  });
  const p = (style: string, content: string) => `<p style="margin:0 0 16px;${style}">${content}</p>`;
  const html = blocks.map((block) => {
    switch (block.kind) {
      case "text":
        return p("color:#52525b;font-size:15px", block.lines.map(escape).join("<br>"));
      case "strong":
        return p("", [`<strong>${escape(block.lines[0]!)}</strong>`, ...block.lines.slice(1).map(escape)].join("<br>"));
      case "code":
        return p(
          "",
          `${escape(block.label)}<br><span style="font-size:32px;line-height:1.3;font-weight:bold;letter-spacing:3px">${escape(block.code)}</span>`,
        );
      case "part":
        return p("", `<strong>${escape(block.title)}</strong><br>${block.lines.map(escape).join("<br>")}`);
      // On lines of their own, far enough apart for a thumb.
      case "links":
        return block.links
          .map(({ label, href, shown }) =>
            p(
              "",
              `<a href="${escape(href)}" style="color:#1d4ed8">${escape(href.startsWith("tel:") ? `${label}: ${shown}` : label)}</a>`,
            ),
          )
          .join("\n");
    }
  });
  return {
    // A subject is one line, whatever stands in a name.
    subject: oneLine(subject),
    text: [title, ...text].join("\n\n"),
    html: `<!doctype html>
<html lang="${language}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(oneLine(subject))}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<div style="max-width:560px;margin:0 auto;padding:20px 16px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;color:#18181b;overflow-wrap:anywhere">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escape(title)}</h1>
${html.join("\n")}
</div>
</body>
</html>`,
  };
}
