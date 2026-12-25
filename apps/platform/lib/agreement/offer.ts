/**
 * What the customer sees and signs, as platform.agreement_offer() answers it.
 * Nothing in it is worked out by us: the page only shows it, and sends its
 * order_hash back as it is.
 *
 * Amounts are whole numbers in the currency's smallest unit; `decimals` says
 * how many digits come after the point. Times are UTC, shown in `time_zone`.
 */
import type { Language, Texts } from "./form";

type Rented = {
  rental_id: string;
  name: string;
  starts_at: string;
  ends_at: string;
  place: string | null;
};
export type OfferBike = Rented & { units: { plate?: string | null; frame_number?: string | null }[] };
export type OfferOther = Rented & { quantity: number };

export type OfferLine = {
  rental_id: string | null;
  /** The database's word: period, extra, sale_item, fee, manual, credit, marketplace_fee. */
  kind: string;
  name: string | null;
  from: string | null;
  to: string | null;
  quantity: number;
  amount: number;
  vat_rate_bp: number | null;
  vat: number;
  vat_included: boolean | null;
  cover: boolean;
};

export type OfferOrder = {
  number: number;
  shop: {
    name: string;
    legal_name: string | null;
    address: string | null;
    /** The place's name, only when the shop's papers have no address of their own. */
    place: string | null;
  };
  time_zone: string;
  bikes: OfferBike[];
  others: OfferOther[];
  lines: OfferLine[];
  vat_on_top: number;
  total: number;
  deposit: number;
  currency: string;
  decimals: number;
  cover: boolean;
};

export type OfferTerms = {
  version: number;
  format: number;
  hash: string;
  language: Language;
  texts: Texts;
};

export type Offer = { order: OfferOrder; order_hash: string; terms: OfferTerms };

/** The offer alone, out of an answer that also says `ok` and holds the shop's record of the customer. */
export function offerOf(value: unknown): Offer | null {
  const { order, order_hash, terms } = (value ?? {}) as Partial<Offer>;
  return order && typeof order_hash === "string" && terms?.texts?.[terms.language]
    ? { order, order_hash, terms }
    : null;
}
