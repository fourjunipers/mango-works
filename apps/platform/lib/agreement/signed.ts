/** The signed agreements of an order, for the screens: platform.order_agreements(). */
import type { DetailField } from "./details";
import type { Language } from "./form";

export type CoverAnswer = "yes" | "no" | "not_asked" | "on_order";

export type SignedAgreement = {
  id: string;
  signed_at: string;
  language: Language;
  version: number;
  /** Null once it was withdrawn: the name is erased with the rest. */
  signed_by: string | null;
  /** On the shop's device, or on the customer's own phone by a link. */
  way: "device" | "link";
  given_by_name: string | null;
  answer: CoverAnswer;
  /** The first pickup and the last return, as signed. */
  starts_at: string | null;
  ends_at: string | null;
  total: number;
  currency: string;
  decimals: number;
  differs: DetailField[];
  to_check: boolean;
  erased: boolean;
  /** "Withdraw and erase", only of one signed by link. */
  withdrawn_at: string | null;
  withdrawn_by_name: string | null;
};

/** How the order's last link stands: platform_private.agreement_link_state(). */
export type SentLink = {
  id: string;
  state:
    | "open" | "signed" | "withdrawn" | "replaced" | "refused" | "expired" | "pickup"
    | "order" | "customer" | "newer" | "maker";
  until: string;
  made_at: string;
  made_by_name: string | null;
};

export type OrderAgreements =
  /** It couldn't be read: the card says so, and the order page still opens. */
  | { read: false }
  | {
      read: true;
      /** The newest first. */
      agreements: SignedAgreement[];
      /** Why it can't be given now, or null. */
      refused: string | null;
      /** The bikes that have no unit chosen yet: Give asks first. */
      noPlate: string[];
      /** The languages the terms are written in, for the paper to sign by hand; none when it can't be given. */
      languages: Language[];
      /** The customer's name as it is now, to hold against who signed by link. */
      nameOnOrder: string | null;
      /** The last link made for it. */
      link: SentLink | null;
      /** Links can be sent: the server's setting is there. */
      sends: boolean;
      /** This person may withdraw and erase: owners and managers. The database asks again. */
      mayErase: boolean;
    };

/** The agreement that counts: the newest that wasn't withdrawn. */
export const countingAgreement = (all: OrderAgreements | null): SignedAgreement | null =>
  (all?.read && all.agreements.find((one) => !one.withdrawn_at)) || null;

const plainName = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Signed by link under another name than the order's: that name, or null.
 * Nobody of the shop stood by, so the card says it in red. Other capitals or
 * spaces are no other name.
 */
export function otherName(signed: SignedAgreement, nameOnOrder: string | null): string | null {
  if (signed.way !== "link" || signed.erased || !signed.signed_by || !nameOnOrder) return null;
  return plainName(signed.signed_by) === plainName(nameOnOrder) ? null : nameOnOrder;
}

/** The addresses of the agreement's pages, all under the order. */
export const agreementPaths = (slug: string, orderId: string) => {
  const order = `/${slug}/orders/${orderId}`;
  return {
    order,
    give: `${order}/agreement`,
    thanks: (id: string) => `${order}/agreement/${id}`,
    view: (id: string) => `${order}/agreements/${id}`,
    check: (id: string) => `${order}/agreements/${id}/check`,
  };
};
