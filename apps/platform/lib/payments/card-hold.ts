import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { atMostOne } from "@mango/db/rows";
import { qrSvg } from "../qr";
import { isOrderTryAgain } from "../try-again";
import type { Engine } from "./engine";
import { doHoldStep } from "./hold";
import type { HoldAsked, HoldPage, HoldRead, PageClosed, StepAsked, StepWish } from "./hold-shown";
import { readStaffLink } from "./link-staff";
import { closeOrderPage, openPaymentPage } from "./open";
import { checkOrderPayments, readOrderPayments } from "./order";
import { standsOf, type OrderPage } from "./shown";

type Db = Awaited<ReturnType<typeof createClient>>;

/** Where the provider sends the customer: app/pay/back, two fixed sentences. */
export const HELD_PATH = "/pay/back?held";
export const STOPPED_PATH = "/pay/back";

/**
 * "Hold on card": the page over what the deposit still asks. How much, the
 * database says. Pressed twice, it is the same page.
 */
export async function askCardHold(engine: Engine, db: Db, tenantId: string, orderId: string): Promise<HoldAsked> {
  // As the member: an order they can't see has no page.
  const { data, error } = await atMostOne(
    db.from("orders").select("number").eq("tenant_id", tenantId).eq("id", orderId),
  );
  if (error) return { ok: false, reason: "try_again" };
  if (!data) return { ok: false, reason: "not_found" };
  const opened = await openPaymentPage(engine, {
    tenantId,
    orderId,
    kind: "hold",
    part: "deposit",
    methods: ["card"],
    title: `Deposit, order ${data.number}`,
    returnPath: HELD_PATH,
    backPath: STOPPED_PATH,
    // The customer's phone knows their language; the tablet's is the staff's.
    locale: "auto",
  });
  if (!opened.ok) return opened;
  return { ...opened, qr: await qrSvg(opened.address) };
}

/**
 * "Take cash instead": the card page is closed at the provider, and the books
 * hear how it ended. Only `ok` means that nobody can give a card there any
 * more; finished in the last second it is `already_paid`.
 */
export async function closeCardHold(
  engine: Engine,
  db: Db,
  tenantId: string,
  orderId: string,
  pageId: string,
): Promise<PageClosed> {
  const payments = await readOrderPayments(db, tenantId, orderId);
  if (!payments) return { ok: false, reason: "try_again" };
  const page = payments === "not_allowed" ? undefined : payments.pages.find((p) => p.id === pageId && p.kind === "hold");
  if (!page) return { ok: false, reason: "not_allowed" };
  if (["held", "taken"].includes(page.state ?? "")) return { ok: false, reason: "already_paid" };
  return closeOrderPage(engine, pageId);
}

const shownHold = (page: OrderPage, now: number): HoldPage => ({
  id: page.id,
  stands: standsOf(page, now),
  amount: page.amount,
  currency: page.currency,
  closesAt: page.closes_at,
  endsAt: page.hold_ends_at ?? null,
  step: page.step ?? null,
  taken: page.taken ? { amount: page.taken.amount, inBooks: page.taken.in_books } : null,
});

/** One hold of the order, as the books have it; `ask`: the provider is asked first. */
export async function readCardHold(
  engine: Engine,
  db: Db,
  tenantId: string,
  orderId: string,
  pageId: string,
  ask: boolean,
): Promise<HoldRead> {
  const read = async (): Promise<OrderPage | "not_allowed" | null> => {
    const payments = await readOrderPayments(db, tenantId, orderId);
    if (!payments || payments === "not_allowed") return payments;
    return payments.pages.find((p) => p.id === pageId && p.kind === "hold") ?? "not_allowed";
  };
  let page = await read();
  let trouble: Extract<HoldRead, { ok: true }>["trouble"] = null;
  if (ask && page && page !== "not_allowed") {
    const checked = await checkOrderPayments(engine, { pages: [page], red_lines: [] });
    if (!checked.ok) trouble = checked.reason;
    page = await read();
  }
  if (page === "not_allowed") return { ok: false, reason: "not_allowed" };
  return page ? { ok: true, page: shownHold(page, Date.now()), trouble } : { ok: false, reason: "try_again" };
}

type Asked = Record<string, unknown> & { ok: boolean; reason?: string; step_id?: string; state?: string | null };

/** The hold stands no longer: how it ended, in the words a step ends with. */
const NOT_HELD: Record<string, "already_taken" | "already_let_go" | "hold_ended"> = {
  taken: "already_taken",
  let_go: "already_let_go",
  ran_out: "hold_ended",
};
const TOLD = [
  "not_allowed",
  "not_found",
  "not_in_books",
  "page_open",
  "step_open",
  "order_changed",
  "deposit_exceeded",
  "overpayment",
] as const;

/**
 * "Keep" or "Let go": the member asks, and the database writes the step under
 * their rights; then our server sends it. Another step, sent 5 minutes ago or
 * more and unanswered, is looked at first: if it never got there, or was
 * refused, the wish is asked once more.
 */
export async function askHoldStep(engine: Engine, db: Db, tenantId: string, wish: StepWish): Promise<StepAsked> {
  const { what, orderId: order_id, pageId: page_id } = wish;
  const request =
    what === "keep"
      ? { what, order_id, page_id, amount: wish.amount, shown: { held: wish.shown.held, open: wish.shown.open } }
      : { what, order_id, page_id };
  for (let settledOld = false; ; settledOld = true) {
    const { data, error } = await db.rpc(
      "ask_hold_step" as never,
      { p_tenant_id: tenantId, p_request: request } as never,
    );
    if (error) {
      if (!error.code || isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
      console.error(`payments: ask_hold_step ${error.code}`);
      return { ok: false, reason: "failed" };
    }
    const asked = data as unknown as Asked | null;
    if (asked?.ok && asked.step_id) return doHoldStep(engine, asked.step_id);
    if (asked?.reason === "step_old" && asked.step_id && !settledOld) {
      const old = await doHoldStep(engine, asked.step_id, { lookOnly: true });
      // It did happen: that is the answer, and nothing else can be asked of this hold.
      if (old.ok || old.reason === "failed") return old;
      if (old.reason !== "no_answer" && old.reason !== "try_again") continue;
    }
    if (asked?.reason === "not_held") return { ok: false, reason: NOT_HELD[asked.state ?? ""] ?? "nothing_held" };
    const reason = asked?.reason === "step_old" ? "step_open" : TOLD.find((r) => r === asked?.reason);
    if (!reason) return { ok: false, reason: "failed" };
    if (reason === "page_open") {
      // Whose page? One of the living link's goes when that is withdrawn.
      const read = await readStaffLink(db, tenantId, order_id);
      if (read.ok && read.link?.page_open) return { ok: false, reason: "link_page_open", linkId: read.link.id };
    }
    const { held, open, left, amount, what: other } = asked as Partial<Extract<StepAsked, { ok: false }>>;
    return { ok: false, reason, held, open, left, amount, what: other };
  }
}
