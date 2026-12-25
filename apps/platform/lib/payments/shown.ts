/**
 * What an order says about its payment pages (platform.order_payment_pages()):
 * every page something can still happen on, and beside those the newest one.
 * Pure, so that the screen and "Check now" mean the same pages.
 */
export type OrderPage = {
  id: string;
  kind: "payment" | "hold";
  /** The provider's, or "unread", "refunded", "charged_back" (payment_page_shown()). */
  state: string | null;
  /** What the page asked for, never what arrived. */
  amount: number;
  currency: string;
  closes_at: string;
  /** When the hold on the card ends, as the provider said it last. Not `closes_at`, the page's own end. */
  hold_ends_at?: string | null;
  /** On a hold that stands: what was asked of it and is not answered yet. */
  step?: { what: "keep" | "let_go"; amount: number } | null;
  /** On a hold: what was taken from it, and whether the ledger has it. */
  taken?: { amount: number; in_books: boolean } | null;
};

export type RedLine = {
  id: string;
  what: string;
  amount: number | null;
  currency: string;
  answer_by: string | null;
  created_at: string;
};

export type OrderPayments = {
  order_status?: string;
  pages: OrderPage[];
  red_lines: RedLine[];
  /** There is a red line, and this member doesn't see it. */
  ask_manager?: boolean;
};

export type Stands = "waiting" | "checking" | "paid" | "refunded" | "charged_back" | "held" | "taken" | "ended";
export type ShownPage = Omit<OrderPage, "state" | "closes_at"> & { stands: Stands; closesAt: string };

const OPEN: readonly Stands[] = ["waiting", "checking", "held"];

/**
 * "Still checking" is everything we can't be sure of: no answer yet, the bank
 * is at it, one that can't be read, or a page that should have closed and nobody has asked since.
 */
export function standsOf({ state, closes_at }: Pick<OrderPage, "state" | "closes_at">, now: number): Stands {
  switch (state) {
    case "awaiting_customer":
      return now < Date.parse(closes_at) ? "waiting" : "checking";
    case "paid":
    case "refunded":
    case "charged_back":
    case "held":
    case "taken":
      return state;
    case "canceled":
    case "expired":
    case "failed":
    case "let_go":
    case "ran_out":
      return "ended";
    default:
      return "checking";
  }
}

/** Newest first, as they come. */
export function shownPages(pages: OrderPage[], now: number): ShownPage[] {
  return pages
    .map(({ state, closes_at, ...page }) => ({ ...page, closesAt: closes_at, stands: standsOf({ state, closes_at }, now) }))
    .filter((page, i) => i === 0 || OPEN.includes(page.stands));
}
