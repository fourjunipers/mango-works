import "server-only";
import { cache } from "react";
import { createClient } from "@mango/db/platform-server";
import { filesConfig } from "../files/config";
import type { DetailField, Details } from "./details";
import { languages, type Language, type LanguageTexts } from "./form";
import { offerOf, type Offer, type OfferOrder } from "./offer";
import type { OrderAgreements, SignedAgreement } from "./signed";
import type { Strokes } from "./strokes";

/**
 * The reads of a signed agreement, as the signed-in person: the database
 * asks for the role (owner, manager, staff). A failure is an answer, never
 * thrown: a thrown database error would be logged with its details.
 */
type Refused = { ok: false; reason: string };

async function ask<T extends object>(fn: string, args: Record<string, unknown>): Promise<({ ok: true } & T) | Refused> {
  try {
    const { data, error } = await (await createClient()).rpc(fn as never, args as never);
    if (error) {
      console.error("agreement read", fn, error.code);
      return { ok: false, reason: "failed" };
    }
    const answer = data as unknown as ({ ok: true } & T) | Refused | null;
    return answer?.ok === true || typeof answer?.reason === "string" ? answer : { ok: false, reason: "failed" };
  } catch {
    console.error("agreement read", fn, "no answer");
    return { ok: false, reason: "failed" };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound: Refused = { ok: false, reason: "not_found" };

/** What Give shows, read once for the page and its title. */
export const readOffer = cache(
  async (
    tenantId: string,
    orderId: string,
  ): Promise<{ ok: true; offer: Offer; customer: Record<DetailField, string | null> } | Refused> => {
    if (!UUID.test(orderId)) return notFound;
    const answer = await ask<Offer & { customer: Record<DetailField, string | null> }>("agreement_offer", {
      p_tenant_id: tenantId,
      p_order_id: orderId,
    });
    if (!answer.ok) return answer;
    const offer = offerOf(answer);
    return offer ? { ok: true, offer, customer: answer.customer } : { ok: false, reason: "failed" };
  },
);

export const readSigned = cache(
  async (tenantId: string, orderId: string): Promise<{ ok: true; agreements: SignedAgreement[] } | Refused> =>
    UUID.test(orderId)
      ? ask<{ agreements: SignedAgreement[] }>("order_agreements", { p_tenant_id: tenantId, p_order_id: orderId })
      : notFound,
);

/** Where each agreement's copy in the shop's own Drive stands; empty when file storage is off or it can't be read. */
async function readDrive(tenantId: string, orderId: string): Promise<Map<string, SignedAgreement["drive"]>> {
  if (!filesConfig() || !UUID.test(orderId)) return new Map();
  const answer = await ask<{ agreements: Required<Pick<SignedAgreement, "id" | "drive">>[] }>("agreement_drive_state", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  return new Map(answer.ok ? answer.agreements.map((one) => [one.id, one.drive]) : []);
}

/**
 * What the order page needs for its Agreement card and its pickup line.
 * Null: the shop has no saved terms, so nothing of it shows.
 */
export async function readOrderAgreements(tenantId: string, orderId: string): Promise<OrderAgreements | null> {
  try {
    const db = await createClient();
    const [versions, offer, signed, drive] = await Promise.all([
      db.from("agreement_versions").select("version").eq("tenant_id", tenantId).limit(1),
      readOffer(tenantId, orderId),
      readSigned(tenantId, orderId),
      readDrive(tenantId, orderId),
    ]);
    if (versions.error) return { read: false };
    if (versions.data.length === 0) return null;
    if (!signed.ok) return { read: false };
    return {
      read: true,
      agreements: signed.agreements.map((one) => ({ ...one, drive: drive.get(one.id) })),
      refused: offer.ok ? null : offer.reason,
      noPlate: offer.ok ? offer.offer.order.bikes.filter((b) => b.units.length === 0).map((b) => b.name) : [],
      languages: offer.ok ? languages.filter((one) => offer.offer.terms.texts[one]) : [],
    };
  } catch {
    return { read: false };
  }
}

/** One signed agreement as it was signed; the personal part goes with "Delete customer". */
export type AgreementView = {
  id: string;
  order_id: string;
  customer_id: string;
  language: Language;
  signed_at: string;
  given_by_name: string | null;
  content: {
    order: OfferOrder;
    ticks: unknown;
    /** The question and the chosen answer, word for word. */
    cover: { answer: "yes" | "no" | "not_asked" | "on_order"; question: string | null; chosen: string | null };
  };
  answer: "yes" | "no" | "not_asked" | "on_order";
  texts: LanguageTexts;
  details: { [field in keyof Details]: string | null };
  strokes: Strokes | null;
  differs: DetailField[];
  to_check: boolean;
  erased_at: string | null;
};

export async function readAgreement(
  tenantId: string,
  agreementId: string,
): Promise<{ ok: true; agreement: AgreementView } | Refused> {
  return UUID.test(agreementId)
    ? ask<{ agreement: AgreementView }>("agreement_view", { p_tenant_id: tenantId, p_agreement_id: agreementId })
    : notFound;
}
