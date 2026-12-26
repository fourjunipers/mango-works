"use client";

import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Mail } from "lucide-react";
import { sendOrderMail } from "@/app/[tenant]/orders/[id]/mail-actions";
import { useOrderFormat } from "@/components/order/format";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { answered } from "@/lib/no-answer";
import { isLate, mailLine, mayPress, type MailOffer, type MailTo, type OrderMails, type OrderMessage } from "@/lib/order-mail";
import { cn } from "@/lib/utils";

/**
 * Emails on an order: "Send by email" at a paper, at the signed agreement and
 * for a late rental; what was sent; and the red line for an address that sent
 * an email back. An order page puts OrderMailProvider around itself and places
 * the parts; without `mails` (sending is off) every one of them is nothing.
 */
type Page = { slug: string; orderId: string; timeZone: string };
const Mails = createContext<(Page & { mails: OrderMails }) | null>(null);

export function OrderMailProvider({ mails, children, ...page }: Page & { mails: OrderMails | null; children: ReactNode }) {
  return <Mails value={mails && { ...page, mails }}>{children}</Mails>;
}

/** At one paper or agreement of the order. `what`: its name, for the window and for a screen reader. */
export function SendByEmail({ mailKey, what }: { mailKey: string; what: string }) {
  const page = useContext(Mails);
  const offer = page?.mails.offers.find((o) => o.key === mailKey);
  return page && offer ? <SendMail {...page} offer={offer} what={what} /> : null;
}

/** How it stands, and the button that opens the window. */
export function SendMail({ offer, what, ...page }: Page & { mails: MailTo; offer: MailOffer; what: string }) {
  const t = useTranslations("OrderMail");
  const [open, setOpen] = useState(false);
  const { again } = mailLine(offer);
  const line = offer.refused ? t(`refused.${offer.refused}`) : <Standing offer={offer} timeZone={page.timeZone} />;
  return (
    <span data-testid="send-by-email" className="inline-flex flex-wrap items-center gap-x-2 text-sm">
      {mayPress(offer) && (
        <button
          type="button"
          aria-label={`${t(again ? "again" : "send")}: ${what}`}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 font-medium underline underline-offset-4 hover:bg-muted"
          onClick={() => setOpen(true)}
        >
          <Mail aria-hidden className="size-4" />
          {t(again ? "again" : "send")}
        </button>
      )}
      <span role="status" className={cn("text-muted-foreground", offer.state === "returned" && "text-destructive")}>
        {line}
      </span>
      <OrderSheet open={open} onClose={() => setOpen(false)} title={what}>
        <SendForm {...page} offer={offer} onDone={() => setOpen(false)} />
      </OrderSheet>
    </span>
  );
}

function Standing({ offer: { state, at }, timeZone }: { offer: MailOffer; timeZone: string }) {
  const t = useTranslations("OrderMail.state");
  const f = useOrderFormat("USD", timeZone);
  // Without an address there is a button all the same; its window says why.
  if (state === "offer" || state === "no_email") return null;
  return t(state, { time: at ? f.when(at) : "" });
}

/** The window: the address, large, and one press. */
export function SendForm({
  slug,
  orderId,
  timeZone,
  mails: { email, returned, reply },
  offer,
  onDone,
}: Page & { mails: MailTo; offer: MailOffer; onDone: () => void }) {
  const t = useTranslations("OrderMail");
  const f = useOrderFormat("USD", timeZone);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [refusal, setRefusal] = useState<string | null>(null);
  const { again } = mailLine(offer);
  if (!email) return <p className="text-sm">{t("noEmail")}</p>;
  if (!reply)
    return (
      <p className="text-sm">
        {t("noReply")}{" "}
        <Link href={`/${slug}/locations`} className="font-medium underline underline-offset-4">
          {t("toLocations")}
        </Link>
      </p>
    );
  // Somebody else pressed meanwhile, and this window was open.
  if (!mayPress(offer))
    return (
      <p role="status" className="text-sm">
        {offer.refused ? t(`refused.${offer.refused}`) : t("state.waiting")}
      </p>
    );
  const send = () =>
    start(async () => {
      setRefusal(null);
      const answer = await answered(
        () => sendOrderMail({ slug, orderId }, { key: offer.key, email, last: offer.last ?? null, again }),
        { ok: false as const, reason: "no_answer" },
      );
      if (answer.ok) return onDone();
      setRefusal(answer.reason);
      // What the screen knew is old: the address, or where it stands.
      if (answer.reason !== "no_answer") router.refresh();
    });
  return (
    <form
      data-testid="send-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) send();
      }}
    >
      <p className="text-sm text-muted-foreground">{t("to")}</p>
      <p className="mt-1 text-xl font-semibold wrap-anywhere" data-testid="send-to">{email}</p>
      {returned && <p className="mt-3 text-sm text-destructive">{t(`address.${returned}`)}</p>}
      {again && offer.state !== "returned" && (
        <p className="mt-3 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground">
          {t(offer.state === "unclear" ? "ask.unclear" : "ask.sent", { time: offer.at ? f.when(offer.at) : "" })}
        </p>
      )}
      {offer.kind === "agreement" && <p className="mt-3 text-sm">{t("checkAddress")}</p>}
      {refusal && (
        <p role="alert" className="mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          {t(`refusal.${isSaid(refusal) ? refusal : "other"}`)}
        </p>
      )}
      <Button type="submit" className="mt-4 h-11 w-full" disabled={pending}>
        {t(pending ? "sending" : again ? "again" : "sendNow")}
      </Button>
    </form>
  );
}

/** The refusals with words of their own. */
export const said = [
  "email_changed",
  "nothing_to_send",
  "other_customer",
  "to_check",
  "no_email",
  "no_reply_address",
  "too_many_today",
  "already_sent",
  "may_have_been_sent",
  "not_allowed",
  "try_again",
  "no_answer",
  "sending_off",
] as const;
const isSaid = (reason: string): reason is (typeof said)[number] => (said as readonly string[]).includes(reason);

/** The customer's address sent an email back: red, until they have another one. */
export function MailTop() {
  const t = useTranslations("OrderMail");
  const { email, returned } = useContext(Mails)?.mails ?? {};
  if (!email || !returned) return null;
  return (
    <p role="alert" data-testid="mail-returned" className="mb-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm wrap-anywhere text-destructive">
      {t(`top.${returned}`, { email })}
    </p>
  );
}

/** A rental of this order is past its end: the reminder that Send is for. */
export function LateMailLine() {
  const t = useTranslations("OrderMail");
  const page = useContext(Mails);
  return page?.mails.offers.filter(isLate).map((offer) => (
    <div key={offer.key} data-testid="late-mail" className="mb-4 flex flex-wrap items-center justify-between gap-x-3 rounded-lg border px-3 py-1 text-sm">
      <span>{t(`late.${offer.kind as "end_of_rental" | "overdue_customer"}`)}</span>
      <SendMail {...page} offer={offer} what={t(`kind.${offer.kind}`)} />
    </div>
  ));
}

/** What was sent about this order, folded: one line until it is opened. */
export function OrderMessages() {
  const t = useTranslations("OrderMail");
  const page = useContext(Mails);
  if (!page || page.mails.messages.length === 0) return null;
  const { messages, offers } = page.mails;
  // Open by itself while the right one, after a canceled one, hasn't been sent.
  const open = messages.some((m) => offers.some((o) => o.key === m.instead?.key && o.state === "offer"));
  return (
    <details data-testid="order-messages" open={open} className="min-w-0 rounded-lg border bg-card px-3 sm:px-4">
      <summary className="flex min-h-11 cursor-pointer items-center text-[0.95rem] font-semibold">
        {t("messages", { count: messages.length })}
      </summary>
      <ul className="divide-y pb-2">
        {messages.map((message) => (
          <Message key={message.id} message={message} timeZone={page.timeZone} />
        ))}
      </ul>
    </details>
  );
}

const kinds = [
  "booking_confirmed",
  "booking_new",
  "booking_canceled",
  "end_of_rental",
  "overdue_customer",
  "overdue_staff",
  "paper",
  "agreement",
] as const;

function Message({ message: m, timeZone }: { message: OrderMessage; timeZone: string }) {
  const t = useTranslations("OrderMail");
  const tPaper = useTranslations("Papers.kind");
  const f = useOrderFormat("USD", timeZone);
  const kind = kinds.find((k) => k === m.kind);
  const to =
    m.recipient === "shop"
      ? t("toShop")
      : m.name === null
        ? t("toDeleted")
        : (m.to ?? t("toEarlier", { name: m.name }));
  const why = m.why === "address_changed" || m.why === "address_returned" ? t(`why.${m.why}`) : null;
  const right = m.instead ? `${tPaper(m.instead.kind)} ${m.instead.code}` : "";
  return (
    <li className="py-2.5 text-sm">
      <p className="font-medium">
        {m.paper ? tPaper(m.paper) : kind ? t(`kind.${kind}`) : m.kind} {m.code && <span className="tabular-nums">{m.code}</span>}
      </p>
      <p className="wrap-anywhere">{to}</p>
      <p className={cn("text-muted-foreground", m.state === "returned" && "text-destructive")}>
        {m.state === "returned" ? t(`came.${m.returned_why ?? "returned"}`) : t(`stands.${m.state}`)}
        {" · "}
        {f.when(m.sent_at ?? m.at)}
      </p>
      {m.canceled && (
        <p data-testid="canceled-since">
          <span className="text-destructive">{t(m.kind === "agreement" ? "withdrawnSince" : "canceledSince")}</span> {m.instead && t("instead", { what: right })}
        </p>
      )}
      {m.instead && <SendByEmail mailKey={m.instead.key} what={right} />}
      {m.state === "not_sent" && why && <p className="text-muted-foreground">{why}</p>}
      {m.text && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center underline underline-offset-4">{t("text")}</summary>
          <p className="font-medium wrap-anywhere">{m.subject}</p>
          <p className="mt-1 whitespace-pre-line wrap-anywhere">{m.text}</p>
        </details>
      )}
    </li>
  );
}
