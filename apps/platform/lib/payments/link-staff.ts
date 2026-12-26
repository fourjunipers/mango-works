import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { qrSvg } from "@/lib/qr";
import { isOrderTryAgain } from "@/lib/try-again";
import { linkAddress } from "./link";
import type { LinkAsk, LinkRefusal, LinkState, Refusal, ShownLink } from "./link-shown";

type Db = Awaited<ReturnType<typeof createClient>>;

/** The database's word for a link. Its secret goes into the address, and nowhere else. */
type Row = {
  id: string;
  secret: string;
  part: ShownLink["part"];
  state: LinkState;
  amount: number;
  ends_at: string;
  /** A page of the provider's that was opened from it is open, and nobody is paying there yet. */
  page_open: boolean;
};
type Read = { ok: true; available: boolean; currency: string; open: number; total: number; paid: number; link: Row | null };

const REFUSALS: readonly string[] = [
  "not_allowed", "nothing_to_pay", "overpayment", "reserve_first", "order_closed", "no_account", "try_again",
] satisfies LinkRefusal[];

/** One of the three functions of 20270101004080, as the signed-in member. */
async function call<T extends { ok: true }>(db: Db, fn: string, args: object): Promise<T | Refusal> {
  const { data, error } = await db.rpc(fn as never, args as never);
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    // No code: it may have been done, and nobody told us.
    if (!error.code) return { ok: false, reason: "no_answer" };
    console.error(`payments: ${fn} ${error.code}`);
    return { ok: false, reason: "failed" };
  }
  const answer = data as unknown as T | { ok: false; reason: string } | null;
  if (answer?.ok) return answer;
  const reason = answer?.reason ?? "";
  return { ok: false, reason: REFUSALS.includes(reason) ? (reason as LinkRefusal) : "failed" };
}

export const readStaffLink = (db: Db, tenantId: string, orderId: string, linkId: string | null = null) =>
  call<Read>(db, "payment_link", { p_tenant_id: tenantId, p_order_id: orderId, p_link_id: linkId });

export const makeStaffLink = (db: Db, tenantId: string, orderId: string, ask: LinkAsk) =>
  call<{ ok: true; link: Row }>(db, "make_payment_link", { p_tenant_id: tenantId, p_request: { ...ask, order_id: orderId } });

export const withdrawStaffLink = (db: Db, tenantId: string, linkId: string) =>
  call<{ ok: true; order_id: string; link: Row }>(db, "withdraw_payment_link", { p_tenant_id: tenantId, p_link_id: linkId });

/** With the QR code of its address, drawn here: no other site ever sees it. */
export async function shownLink(siteUrl: string, row: Row): Promise<ShownLink> {
  const address = linkAddress(siteUrl, row.secret);
  const { id, part, state, amount, ends_at: endsAt } = row;
  return { id, part, state, amount, endsAt, address, qr: await qrSvg(address) };
}
