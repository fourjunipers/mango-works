/**
 * The emails of an order as the screens get them (platform.order_mails(),
 * late_mails(); migration 20270101004070). Pure, for screens too.
 */
import type { PaperKindCode } from "./papers-kinds";

export const mailStates = ["offer", "no_email", "waiting", "sent", "not_sent", "unclear", "returned"] as const;
export type MailState = (typeof mailStates)[number];
export type Returned = "returned" | "complained";

/** What Send can be pressed for. */
export type MailOffer = {
  key: string;
  kind: "paper" | "agreement" | "end_of_rental" | "overdue_customer";
  /** Why not now: made for another customer; an agreement still to check. */
  refused: "other_customer" | "to_check" | null;
  state: MailState;
  /** When it was sent, came back, was tried or was pressed. */
  at?: string;
  /** The newest message there is for it: Send says which one the screen knew. */
  last?: number;
};

/** Whom it goes to now, and whether the shop can get an answer. */
export type MailTo = {
  email: string | null;
  /** That address sent an email of this shop back, or complained. */
  returned: Returned | null;
  reply: boolean;
};

export type OrderMessage = {
  id: number;
  kind: string;
  recipient: "customer" | "shop";
  /** Null: the customer was deleted. */
  name: string | null;
  /** Null: the customer has another address by now. */
  to: string | null;
  /** A paper's number, and which kind it is. */
  code: string | null;
  paper: PaperKindCode | null;
  /** The paper went, or may have, and was canceled since (a signed agreement: withdrawn); and the right paper, if there is one. */
  canceled: boolean;
  instead: { key: string; kind: PaperKindCode; code: string } | null;
  state: Exclude<MailState, "offer" | "no_email">;
  returned_why: Returned | null;
  why: string | null;
  at: string;
  sent_at: string | null;
  subject: string | null;
  text: string | null;
};

export type OrderMails = MailTo & { offers: MailOffer[]; messages: OrderMessage[] };

/** A late rental on the Dashboard: its offer, its customer and what is out. */
export type LateMail = Omit<MailOffer, "refused"> &
  MailTo & {
    order_id: string;
    order_number: number;
    name: string | null;
    days: number | null;
    /** The place's, for the times. */
    timezone: string;
    rentals: { product_name: string; plate: string | null }[];
  };

/** The shop's own address (or, without one, those of owners and managers) sent an email back. */
export type ShopMail = { to: string[]; why: Returned };

/** What a press sends to the server. */
export type SendRequest = { key: string; email: string; last: number | null; again: boolean };

export const mayPress = (offer: MailOffer) => offer.refused === null && offer.state !== "waiting";

/** `again`: one went, or may have: a press has to say that it knows. */
export const mailLine = ({ state }: MailOffer) => ({
  again: state === "sent" || state === "returned" || state === "unclear",
});

export const isLate = (offer: MailOffer) => offer.kind === "end_of_rental" || offer.kind === "overdue_customer";
