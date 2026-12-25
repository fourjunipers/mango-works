/**
 * A paper or a signed agreement by email, in the customer's language: the
 * words around the attached PDF. Never a name: who may read the inbox isn't
 * known.
 */
import { createTranslator } from "next-intl";
import { pageMoney } from "@/lib/booking-page-words";
import { paperKinds, type PaperKindCode } from "@/lib/papers-kinds";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import type { StartedMessage } from "./types";

type PaperMailKind = "paper" | "agreement";
export const isPaperMail = <T extends { kind: string }>(message: T): message is T & { kind: PaperMailKind } =>
  message.kind === "paper" || message.kind === "agreement";

/** What outbox_facts() answers of a paper (migration 20270101003930). */
type PaperFacts = {
  order_number: number;
  paper: PaperKindCode;
  code: string;
  /** Its date at the shop, YYYY-MM-DD. */
  date: string;
  /** In minor units. */
  total: string;
  currency: string;
};

const messages = { en, th } as const;

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export function wordPaperMail(
  message: Pick<StartedMessage, "payload" | "shop_name" | "language"> & { kind: PaperMailKind },
): { subject: string; text: string; html: string } {
  const language = /^th(-|$)/i.test(message.language ?? "") ? "th" : "en";
  const t = createTranslator({ locale: language, messages: messages[language], namespace: "Emails" });
  const facts = message.payload as unknown as PaperFacts;
  const shop = message.shop_name.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  const said = () => {
    if (message.kind === "agreement") return [t("paper.agreement.subject", { shop }), t("paper.agreement.body")] as const;
    if (!paperKinds.includes(facts.paper)) throw new Error("No wording for this kind of paper");
    const date = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
      timeZone: "UTC",
      dateStyle: "medium",
    }).format(new Date(`${facts.date}T00:00:00Z`));
    const amount = pageMoney(facts.total, facts.currency, language);
    return [
      t(`paper.${facts.paper}.subject`, { number: facts.code, shop }),
      t(`paper.${facts.paper}.body`, { amount, date }),
    ] as const;
  };
  const [subject, body] = said();
  const paragraphs = [t("greeting"), body, t("order", { number: facts.order_number }), t("footer", { shop })];
  return {
    subject,
    text: paragraphs.join("\n\n"),
    html: paragraphs.map((p) => `<p>${escape(p)}</p>`).join("\n"),
  };
}
