/**
 * An outbox message in words: subject, plain text and HTML, in the reader's
 * language (the customer's, or the shop's locale for staff messages), with
 * times in the place's own time zone. The words are next-intl messages
 * (`Emails.*` in messages/en.json and th.json), so English and Thai are
 * added together and Thai lines go on the review list.
 */
import { createTranslator } from "next-intl";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { isBookingMail, wordBookingMail } from "./booking-mail";
import { isPaperMail, wordPaperMail } from "./paper-mail";
import type { StartedMessage } from "./types";

export type Worded = { subject: string; text: string; html: string };

const messages = { en, th } as const;
type Language = keyof typeof messages;

/** English, or Thai for any Thai tag (th, th-TH, ...). */
export function emailLanguage(tag: string | null | undefined): Language {
  return /^th(-|$)/i.test(tag ?? "") ? "th" : "en";
}

/** The Intl locale used for dates in each language. */
const dateLocale: Record<Language, string> = { en: "en-GB", th: "th-TH" };

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) =>
  typeof value === "number" ? value : Number(value ?? 0);

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Paragraphs as plain text and as minimal HTML. */
function assemble(subject: string, paragraphs: string[]): Worded {
  return {
    subject,
    text: paragraphs.join("\n\n"),
    html: paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n"),
  };
}

/** Words one message. Throws for a kind it does not know. */
export function wordMessage(
  message: Pick<
    StartedMessage,
    "kind" | "payload" | "shop_name" | "language" | "reply_to"
  >,
  /** The app's own address, for the link to the order in the shop's mail. */
  site: string | null = null,
): Worded {
  if (isBookingMail(message)) return wordBookingMail(message, site);
  if (isPaperMail(message)) return wordPaperMail(message);
  const language = emailLanguage(message.language);
  const t = createTranslator({
    locale: language,
    messages: messages[language],
    namespace: "Emails",
  });
  const tKind = createTranslator({
    locale: language,
    messages: messages[language],
    namespace: "Fleet.renewals.kind",
  });
  const facts = message.payload;
  const zone = str(facts.timezone) || "UTC";
  const when = (iso: unknown) =>
    new Intl.DateTimeFormat(dateLocale[language], {
      timeZone: zone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(str(iso)));
  // A renewal's date is a calendar date: shown as that date, whatever zone.
  const day = (isoDate: unknown) =>
    new Intl.DateTimeFormat(dateLocale[language], {
      timeZone: "UTC",
      dateStyle: "medium",
    }).format(new Date(`${str(isoDate)}T00:00:00Z`));
  const month = (yyyyMm: unknown) =>
    new Intl.DateTimeFormat(dateLocale[language], {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    }).format(new Date(`${str(yyyyMm)}-01T00:00:00Z`));
  const kind = (k: unknown) =>
    tKind(str(k) as Parameters<typeof tKind>[0]) as string;
  const plate = (p: unknown) => str(p) || t("noPlate");
  // The rentals a message is about (one message per order, Mark, 2 Dec
  // 2026), as one list in the reader's language: "A, B and C".
  // How many rentals the message lists: "bring it back" or "them".
  const count = () =>
    Array.isArray(facts.rentals) ? Math.max(1, facts.rentals.length) : 1;
  const items = () => {
    const rentals = Array.isArray(facts.rentals)
      ? (facts.rentals as Record<string, unknown>[])
      : [];
    return new Intl.ListFormat(dateLocale[language], {
      style: "long",
      type: "conjunction",
    }).format(
      rentals.map((r) =>
        r.plate
          ? t("item", { product: str(r.product_name), plate: str(r.plate) })
          : str(r.product_name),
      ),
    );
  };
  const shop = message.shop_name;
  const footer = t("footer", { shop });

  switch (message.kind) {
    case "end_of_rental":
      return assemble(t("endOfRental.subject", { shop }), [
        t("greeting"),
        t("endOfRental.ended", {
          items: items(),
          endsAt: when(facts.ends_at),
        }),
        t("endOfRental.returnIt", { shop, count: count() }),
        t("order", { number: num(facts.order_number) }),
        footer,
      ]);
    case "overdue_customer":
      return assemble(t("overdueCustomer.subject", { shop }), [
        t("greeting"),
        t("overdueCustomer.late", {
          items: items(),
          endsAt: when(facts.ends_at),
          days: num(facts.days_overdue),
        }),
        t("overdueCustomer.returnIt", { shop, count: count() }),
        t("order", { number: num(facts.order_number) }),
        footer,
      ]);
    case "overdue_staff":
      return assemble(
        t("overdueStaff.subject", {
          number: num(facts.order_number),
          days: num(facts.days_overdue),
        }),
        [
          t("overdueStaff.late", {
            items: items(),
            number: num(facts.order_number),
            endsAt: when(facts.ends_at),
          }),
          t("overdueStaff.since", {
            overdueAt: when(facts.overdue_at),
            days: num(facts.days_overdue),
          }),
          t("overdueStaff.action"),
        ],
      );
    case "renewal_reminder": {
      const values = {
        plate: plate(facts.plate),
        kind: kind(facts.renewal_kind),
        date: day(facts.expires_at),
      };
      return assemble(t("renewalReminder.subject", values), [
        t("renewalReminder.body", values),
      ]);
    }
    case "renewal_expired": {
      const values = {
        plate: plate(facts.plate),
        kind: kind(facts.renewal_kind),
        date: day(facts.expires_at),
      };
      return assemble(t("renewalExpired.subject", values), [
        t("renewalExpired.body", values),
      ]);
    }
    case "renewal_digest": {
      const items = Array.isArray(facts.items)
        ? (facts.items as Record<string, unknown>[])
        : [];
      return assemble(
        t("renewalDigest.subject", { month: month(facts.month) }),
        [
          t("renewalDigest.intro", { month: month(facts.month) }),
          ...items.map((i) =>
            t("renewalDigest.line", {
              plate: plate(i.plate),
              kind: kind(i.renewal_kind),
              date: day(i.expires_at),
            }),
          ),
        ],
      );
    }
    default:
      throw new Error(`No wording for outbox kind ${String(message.kind)}`);
  }
}
