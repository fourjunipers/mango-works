/** The signed agreements of an order, for the screens: platform.order_agreements(). */
import type { DetailField } from "./details";
import type { Language } from "./form";

export type CoverAnswer = "yes" | "no" | "not_asked" | "on_order";

export type SignedAgreement = {
  id: string;
  signed_at: string;
  language: Language;
  version: number;
  signed_by: string;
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
  /** Its copy in the shop's own Google Drive. Left out: file storage is off, or it isn't known. */
  drive?: "in_drive" | "coming" | "not_there";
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
    };

/** The agreement that counts: the newest. A withdrawn one, once there are any, is left out here. */
export const countingAgreement = (all: OrderAgreements | null): SignedAgreement | null =>
  (all?.read && all.agreements[0]) || null;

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
