"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import { confirmLinePrice, linePriceFor, type LinePriceSent } from "@/lib/line-price-saved";
import type { ShownPrice } from "@/lib/line-price-words";
import { orderCall, refused, type ActionResult } from "@/lib/order-calls";
import { changeContext, type ChangeContext } from "@/lib/order-changes";
import { requireMembership } from "@/lib/session";

/** The pencil on a saved order's line: what a price comes to, and its store. */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bad = (reason = "invalid_request") => refused({ ok: false, reason });
const isAmount = (v: unknown): v is number => Number.isSafeInteger(v) && Math.abs(v as number) < 1e13;

function sentOf(sent: LinePriceSent): LinePriceSent | null {
  if (
    !sent ||
    typeof sent.rentalId !== "string" ||
    !UUID.test(sent.rentalId) ||
    typeof sent.lineId !== "string" ||
    !UUID.test(sent.lineId) ||
    !["line", "month", "from"].includes(sent.scope) ||
    !isAmount(sent.each) ||
    sent.each < 0
  )
    return null;
  return { rentalId: sent.rentalId, lineId: sent.lineId, scope: sent.scope, each: sent.each };
}

async function contextOf(slug: string, orderId: string) {
  const { membership } = await requireMembership(slug);
  const db = await createClient();
  return { db, ctx: await changeContext(db, membership.tenant.id, orderId) };
}

export async function previewLinePrice(
  slug: string,
  orderId: string,
  price: LinePriceSent,
): Promise<ActionResult<{ shown: ShownPrice }>> {
  const sent = sentOf(price);
  if (!UUID.test(orderId) || !sent) return bad();
  const { ctx } = await contextOf(slug, orderId);
  if ("ok" in ctx && ctx.ok === false) return refused(ctx);
  const now = await linePriceFor(ctx as ChangeContext, sent);
  return now.ok ? { ok: true, shown: now.shown } : refused(now);
}

export async function saveLinePrice(
  slug: string,
  orderId: string,
  price: LinePriceSent,
  shown: ShownPrice,
): Promise<ActionResult> {
  const sent = sentOf(price);
  if (!UUID.test(orderId) || !sent || !shown || !isAmount(shown.difference) || !isAmount(shown.balance)) return bad();
  const { db, ctx } = await contextOf(slug, orderId);
  if ("ok" in ctx && ctx.ok === false) return refused(ctx);
  const { answer } = await confirmLinePrice(
    ctx as ChangeContext,
    sent,
    { difference: shown.difference, balance: shown.balance },
    (fn, args) => orderCall(db, fn, args),
  );
  revalidatePath(`/${slug}/orders/${orderId}`);
  return answer.ok ? { ok: true } : refused(answer);
}
