"use server";

import { createClient } from "@mango/db/platform-server";
import { canBooking } from "@/lib/booking-permissions";
import { paymentEngine } from "@/lib/payments/engine";
import { backFromLink, closeStalePages } from "@/lib/payments/link";
import type { LinkAsk, LinkMade, LinkStands, OfferAnswer, Refusal } from "@/lib/payments/link-shown";
import { makeStaffLink, readStaffLink, shownLink, withdrawStaffLink } from "@/lib/payments/link-staff";
import { closeStaleSoon } from "@/lib/payments/stale-soon";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NOT_ALLOWED: Refusal = { ok: false, reason: "not_allowed" };

/** Who asks, checked by the database once more: null while payments are off, or for who takes no money. */
async function member(slug: string, ...ids: string[]) {
  const { membership } = await requireMembership(slug);
  const engine = paymentEngine();
  if (!engine || !canBooking(membership.role, "orders") || !ids.every((id) => UUID.test(String(id)))) return null;
  return { engine, tenantId: membership.tenant.id, db: await createClient() };
}

/** The window opens: what is open now, and the link there is. */
export async function openPaymentLinkAction(slug: string, orderId: string): Promise<OfferAnswer> {
  const who = await member(slug, orderId);
  if (!who) return NOT_ALLOWED;
  const read = await readStaffLink(who.db, who.tenantId, orderId);
  if (!read.ok) return read;
  const { currency, open, total, paid, link } = read;
  return { ok: true, currency, open, total, paid, link: link && (await shownLink(who.engine.config.siteUrl, link)) };
}

/** How much is asked for the database checks, under the order's row. */
export async function makePaymentLinkAction(slug: string, orderId: string, ask: LinkAsk): Promise<LinkMade> {
  const who = await member(slug, orderId);
  if (!who) return NOT_ALLOWED;
  const made = await makeStaffLink(who.db, who.tenantId, orderId, ask);
  if (!made.ok) return made;
  // The page of the link it took the place of.
  closeStaleSoon(who.tenantId, orderId);
  return { ok: true, link: await shownLink(who.engine.config.siteUrl, made.link) };
}

/** How the link stands: by our books, or with the provider asked first. */
export async function readPaymentLinkAction(
  slug: string,
  orderId: string,
  linkId: string,
  provider: boolean,
): Promise<LinkStands> {
  const who = await member(slug, orderId, linkId);
  if (!who) return NOT_ALLOWED;
  const read = () => readStaffLink(who.db, who.tenantId, orderId, linkId);
  let now = await read();
  if (now.ok && now.link && provider && (now.link.state === "pay" || now.link.state === "checking")) {
    await backFromLink(who.engine, now.link.secret, null);
    now = await read();
  }
  if (!now.ok) return now;
  if (!now.link) return { ok: false, reason: "failed" };
  const { state, amount, ends_at: endsAt } = now.link;
  return { ok: true, state, amount, endsAt };
}

/** `closeFirst`: its page is closed before the answer, for a Keep that waits for that. */
export async function withdrawPaymentLinkAction(slug: string, linkId: string, closeFirst = false): Promise<LinkStands> {
  const who = await member(slug, linkId);
  if (!who) return NOT_ALLOWED;
  const done = await withdrawStaffLink(who.db, who.tenantId, linkId);
  if (!done.ok) return done;
  const order = { tenantId: who.tenantId, orderId: done.order_id };
  // Withdrawn it is, whatever comes of the page: the timer closes it otherwise.
  const closed = closeFirst && (await closeStalePages(who.engine, order).then(() => true, () => false));
  if (!closed) closeStaleSoon(who.tenantId, done.order_id);
  const { state, amount, ends_at: endsAt } = done.link;
  return { ok: true, state, amount, endsAt };
}
