import "server-only";
import type { createClient } from "@mango/db/platform-server";
import type { Engine } from "./engine";
import { lookAtPage, type LookRefusal } from "./look";
import { shownPages, type OrderPayments } from "./shown";

type Db = Awaited<ReturnType<typeof createClient>>;

/** As the signed-in member: the database says who sees what. Null: it couldn't be read. */
export async function readOrderPayments(
  db: Db,
  tenantId: string,
  orderId: string,
): Promise<OrderPayments | "not_allowed" | null> {
  const { data, error } = await db.rpc(
    "order_payment_pages" as never,
    { p_tenant_id: tenantId, p_order_id: orderId } as never,
  );
  if (error) {
    console.error(`payments: order_payment_pages ${error.code}`);
    return null;
  }
  const answer = data as unknown as ({ ok: true } & OrderPayments) | { ok: false } | null;
  return answer?.ok
    ? {
        order_status: answer.order_status,
        pages: answer.pages,
        red_lines: answer.red_lines,
        ask_manager: answer.ask_manager,
      }
    : "not_allowed";
}

export type CheckProblem = "not_allowed" | "no_answer" | "try_again" | "not_written" | "not_understood" | "failed";
export type CheckAnswer = { ok: true } | { ok: false; reason: CheckProblem };

/** The most serious first: that one is said. */
const SAID: CheckProblem[] = ["not_written", "not_understood", "no_answer", "try_again", "failed"];
const isSaid = (reason: LookRefusal): reason is Exclude<CheckProblem, "not_allowed"> =>
  (SAID as string[]).includes(reason);

/** "Check now": every page the order shows, looked at as by everybody else. */
export async function checkOrderPayments(
  engine: Engine,
  payments: OrderPayments,
  now = Date.now(),
): Promise<CheckAnswer> {
  const looked = await Promise.all(shownPages(payments.pages, now).map(({ id }) => lookAtPage(engine, id)));
  const wrong = looked.flatMap((l) => (l.ok || !isSaid(l.reason) ? [] : [l.reason]));
  const reason = SAID.find((r) => r !== "not_allowed" && wrong.includes(r as never));
  return reason ? { ok: false, reason } : { ok: true };
}
