import { minorExponent, parseMoney } from "@/lib/money";

/** What the shop's window shows of a payment link. Pure: the browser reads it too. */
export type LinkState = "pay" | "checking" | "paid" | "nothing" | "over";

export type ShownLink = {
  id: string;
  part: "open" | "share" | "amount";
  state: LinkState;
  /** What it asks for at this moment. */
  amount: number;
  endsAt: string;
  address: string;
  /** Inline SVG. */
  qr: string;
};

export type LinkOffer = {
  currency: string;
  open: number;
  total: number;
  paid: number;
  /** The one living link of the order. */
  link: ShownLink | null;
};

export type LinkRefusal =
  | "not_allowed"
  | "nothing_to_pay"
  | "overpayment"
  | "reserve_first"
  | "order_closed"
  | "no_account"
  | "no_answer"
  | "try_again"
  | "failed";
export type Refusal = { ok: false; reason: LinkRefusal };

export type OfferAnswer = ({ ok: true } & LinkOffer) | Refusal;
export type LinkMade = { ok: true; link: ShownLink } | Refusal;
export type LinkStands = { ok: true; state: LinkState; amount: number; endsAt: string } | Refusal;

export type LinkAsk =
  | { part: "open" }
  | { part: "share"; share_bp: number }
  | { part: "amount"; amount: number };

/**
 * A share as make_payment_link() works it out: of everything on the order, in
 * whole baht (or yen), less what is paid, never more than is open. Shown
 * while it is typed; the database's own is what counts.
 */
export function shareAmount({ open, total, paid, currency }: Omit<LinkOffer, "link">, bp: number): number {
  const unit = 10 ** minorExponent(currency);
  return Math.min(open, Math.round((total * bp) / 10_000 / unit) * unit - paid);
}

export type Choice = { part: "open" | "share" | "amount"; percent: string; amount: string };

/** What was chosen, and what it comes to; null: nothing that can be asked for. */
export function askOf(choice: Choice, offer: Omit<LinkOffer, "link">): { ask: LinkAsk; amount: number } | null {
  const fits = (ask: LinkAsk, amount: number | null) =>
    amount !== null && amount > 0 && amount <= offer.open ? { ask, amount } : null;
  if (choice.part === "open") return fits({ part: "open" }, offer.open);
  if (choice.part === "amount") {
    const amount = parseMoney(choice.amount, offer.currency);
    return fits({ part: "amount", amount: amount ?? 0 }, amount);
  }
  // Two places, as basis points: 12.5 is 1250.
  const bp = /^\d{1,3}([.,]\d{1,2})?$/.test(choice.percent.trim())
    ? Math.round(Number(choice.percent.trim().replace(",", ".")) * 100)
    : 0;
  return bp >= 1 && bp <= 10_000 ? fits({ part: "share", share_bp: bp }, shareAmount(offer, bp)) : null;
}
