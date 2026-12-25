import "server-only";
import { after } from "next/server";
import { DoorError, type LinkRow } from "./doors";
import { paymentEngine, type Engine } from "./engine";
import { again, lookAtPage } from "./look";
import { closeOrderPage, openPaymentPage } from "./open";

/**
 * THE PAYMENT LINK (20270101003980): an address of ours, /pay/link/<secret>,
 * that lives until it is paid, at most 30 days, and opens a fresh page of the
 * provider with each press. The database says what is true now, with every
 * look and under the order's row with every press. Opening the address alone
 * opens nothing: WhatsApp reads a link before anybody presses it.
 *
 * The secret stands in our address and in the shop's window, and nowhere
 * else: not in what the provider gets, not in a log, not in an error.
 */
export const LINK_PATH = "/pay/link";
/** Where the provider sends the customer back to. Nothing in it says whose link it was. */
export const LINK_BACK = `${LINK_PATH}/back`;
export const linkAddress = (siteUrl: string, secret: string) => `${siteUrl}${LINK_PATH}/${secret}`;

const SECRET = /^[0-9a-f]{64}$/;
export const isLinkSecret = (secret: unknown): secret is string => typeof secret === "string" && SECRET.test(secret);

/** What whoever holds the link sees. */
export type LinkFace = {
  /** `over`: ask the shop for a new link. `nothing`: nothing to pay. */
  state: LinkRow["state"];
  shop: string | null;
  /** Only with `pay`. */
  amount: number | null;
  currency: string | null;
};

const NO_LINK: LinkFace = { state: "over", shop: null, amount: null, currency: null };

const faceOf = ({ state, shop, amount, currency }: LinkRow): LinkFace => ({ state, shop, amount, currency });

/** Null: the link's row; undefined: the database didn't answer. */
async function read(engine: Engine, secret: string): Promise<LinkRow | null | undefined> {
  if (!isLinkSecret(secret)) return null;
  try {
    const row = await again(() => engine.doors.link(secret));
    return row.ok ? row : null;
  } catch (error) {
    noted(engine, error);
    return undefined;
  }
}

function noted(engine: Engine, error: unknown): void {
  if (!(error instanceof DoorError)) throw error;
  if (error.code !== "try_again") engine.report({ what: "books_refused", detail: error.detail });
}

/** What is true of the link now. Null: we couldn't ask. */
export async function readLink(engine: Engine, secret: string): Promise<LinkFace | null> {
  const row = await read(engine, secret);
  return row === undefined ? null : row ? faceOf(row) : NO_LINK;
}

export type Pressed =
  | { ok: true; address: string }
  | {
      ok: false;
      /** `look_again`: it isn't to be paid any more, and the page says why. */
      reason: "look_again" | "checking" | "try_again" | "failed";
    };

/** "Pay" was pressed. Pressed twice, by two people: the same page of the provider. */
export async function pressLink(
  engine: Engine,
  secret: string,
  locale: string,
  options: { waitsMs?: number[] } = {},
): Promise<Pressed> {
  const row = await read(engine, secret);
  if (row === undefined) return { ok: false, reason: "try_again" };
  if (row?.state === "checking") return { ok: false, reason: "checking" };
  if (row?.state !== "pay") return { ok: false, reason: "look_again" };
  const opened = await openPaymentPage(
    engine,
    {
      tenantId: row.tenant_id,
      orderId: row.order_id,
      kind: "payment",
      part: "link",
      link_id: row.link_id,
      // PromptPay pays in baht and nothing else.
      methods: row.currency === "THB" ? ["promptpay", "card"] : ["card"],
      title: row.shop.slice(0, 120),
      returnPath: LINK_BACK,
      backPath: LINK_BACK,
      locale,
    },
    options,
  );
  if (opened.ok) return { ok: true, address: opened.address };
  switch (opened.reason) {
    case "already_paid":
    case "nothing_to_pay":
    case "link_over":
    case "order_closed":
    case "not_found":
    case "no_account":
      return { ok: false, reason: "look_again" };
    case "being_paid":
      return { ok: false, reason: "checking" };
    case "no_answer":
    case "try_again":
      return { ok: false, reason: "try_again" };
    default:
      return { ok: false, reason: "failed" };
  }
}

/**
 * Back from the provider's page: the provider is asked first. When it doesn't
 * answer we don't know, and nobody is told to pay again.
 */
export async function backFromLink(engine: Engine, secret: string): Promise<LinkFace | null> {
  const row = await read(engine, secret);
  if (!row) return row === null ? NO_LINK : null;
  const looked = await Promise.all(row.pages.map((id) => lookAtPage(engine, id)));
  const face = await readLink(engine, secret);
  const unsure = looked.some((l) => (l.ok ? !l.written : l.reason !== "never_opened"));
  return face?.state === "pay" && unsure ? { ...face, state: "checking", amount: null } : face;
}

/**
 * Closes the pages that were opened from a link and that no living link asks
 * for any more: money noted at the counter, a canceled order, another amount,
 * a link withdrawn. Answers how many were closed.
 */
export async function closeStalePages(
  engine: Engine,
  order: { tenantId: string; orderId: string } | null = null,
  mayStart: () => boolean = () => true,
): Promise<number> {
  let closed = 0;
  for (const pageId of await again(() => engine.doors.staleLinkPages(order))) {
    if (!mayStart()) break;
    if ((await closeOrderPage(engine, pageId)).ok) closed += 1;
  }
  return closed;
}

/**
 * The same for one order, once the answer has gone to the staff member's
 * screen. Whatever goes wrong here goes wrong here alone: the timer does it
 * within five minutes.
 */
export function closeStaleSoon(tenantId: string, orderId: string): void {
  const engine = paymentEngine();
  if (!engine) return;
  try {
    after(async () => {
      try {
        await closeStalePages(engine, { tenantId, orderId });
      } catch (cause) {
        failed(cause);
      }
    });
  } catch (cause) {
    failed(cause);
  }
}

const failed = (cause: unknown) =>
  console.error(`payments: closing a link's page: ${cause instanceof Error ? cause.message : "failed"}`);
