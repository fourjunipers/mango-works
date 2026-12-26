import "server-only";
import { DoorError, type LinkLook, type LinkRow } from "./doors";
import { type Engine } from "./engine";
import { again, lookAtPage } from "./look";
import { closeOrderPage, openPaymentPage } from "./open";

/**
 * THE PAYMENT LINK (20270101003980): an address of ours, /pay/link/<secret>,
 * that lives until all it asks for is paid, at most 30 days, and opens a page
 * of the provider with each press. The database says what is true now, with every
 * look and under the order's row with every press. Opening the address alone
 * opens nothing: WhatsApp reads a link before anybody presses it.
 *
 * The secret stands in our address, so also in the browser's history, in the
 * chat it was sent by and in the web host's own log of requests: whoever reads
 * it there can do what the customer can, see the shop's name, the amount and
 * "Paid", and pay. We give it to nobody else: the provider doesn't get it, and
 * no log line and no error of ours says it.
 */
export const LINK_PATH = "/pay/link";
/** Where the provider sends the customer back to. Nothing in it says whose link it was. */
export const LINK_BACK = `${LINK_PATH}/back`;
export const linkAddress = (siteUrl: string, secret: string) => `${siteUrl}${LINK_PATH}/${secret}`;

const SECRET = /^[0-9a-f]{64}$/;
export const isLinkSecret = (secret: unknown): secret is string => typeof secret === "string" && SECRET.test(secret);

/** What whoever holds the link sees. */
export type LinkFace = {
  /** `over`: ask the shop for a new link. `nothing`: nothing to pay. `wait`: opened too often in this minute. */
  state: LinkRow["state"] | "wait";
  shop: string | null;
  /** Only with `pay`. */
  amount: number | null;
  currency: string | null;
  /** Said to who comes back from paying: that arrived, and `amount` is the rest. */
  partPaid?: boolean;
};

/** Who asks (visitor.ts), for the counts; null: counted already, or the shop's own window. */
export type Visitor = string | null;

const without = (state: "over" | "wait"): LinkFace => ({ state, shop: null, amount: null, currency: null });

const faceOf = ({ state, shop, amount, currency }: LinkRow): LinkFace => ({ state, shop, amount, currency });

/** Null: no such link. `wait`: too often. Undefined: the database didn't answer. */
async function read(
  engine: Engine,
  secret: string,
  visitor: Visitor,
  what: Exclude<LinkLook, "again"> = "open",
): Promise<LinkRow | null | "wait" | undefined> {
  if (!isLinkSecret(secret)) return null;
  try {
    // Not asked again by itself when a lock was busy: a try counts once.
    const ask = () => engine.doors.link(secret, visitor === null ? "again" : what, visitor);
    const row = await (visitor === null ? again(ask) : ask());
    return row.ok ? row : row.reason === "wait" ? "wait" : null;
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
export async function readLink(engine: Engine, secret: string, visitor: Visitor): Promise<LinkFace | null> {
  const row = await read(engine, secret, visitor);
  if (row === undefined) return null;
  return row === "wait" ? without("wait") : row ? faceOf(row) : without("over");
}

export type Pressed =
  | { ok: true; address: string }
  | {
      ok: false;
      /**
       * `look_again`: it isn't to be paid any more, and the page says why.
       * `wait`: pressed too often, in a minute again. `later`: in a few minutes;
       * the customer's card page for the deposit is open, and stays.
       */
      reason: "look_again" | "checking" | "wait" | "later" | "try_again" | "failed";
    };

/** "Pay" was pressed. Pressed twice, by two people: the same page of the provider. */
export async function pressLink(
  engine: Engine,
  secret: string,
  locale: string,
  visitor: Visitor,
  options: { waitsMs?: number[] } = {},
): Promise<Pressed> {
  const row = await read(engine, secret, visitor, "pay");
  if (row === undefined) return { ok: false, reason: "try_again" };
  if (row === "wait") return { ok: false, reason: "wait" };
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
    case "hold_page_open":
      return { ok: false, reason: "later" };
    case "no_answer":
    case "try_again":
    // A "Keep" from a card hold has no answer yet: it may be taking the same money.
    case "keep_open":
      return { ok: false, reason: "try_again" };
    default:
      return { ok: false, reason: "failed" };
  }
}

/**
 * Back from the provider's page: the provider is asked first. When it doesn't
 * answer we don't know, and nobody is told to pay again.
 */
export async function backFromLink(engine: Engine, secret: string, visitor: Visitor): Promise<LinkFace | null> {
  const row = await read(engine, secret, visitor);
  if (row === undefined) return null;
  if (row === null || row === "wait") return without(row ?? "over");
  const looked = await Promise.all(row.pages.map((id) => lookAtPage(engine, id)));
  const now = await read(engine, secret, null);
  if (!now || now === "wait") return now === undefined ? null : without("over");
  const face = faceOf(now);
  const unsure = looked.some((l) => (l.ok ? !l.written : l.reason !== "never_opened"));
  if (face.state === "pay" && unsure) return { ...face, state: "checking", amount: null };
  return now.part_paid ? { ...face, partPaid: true } : face;
}

/**
 * Closes the pages that were opened from a link and could take too much:
 * money noted at the counter, a price lowered, an order no longer reserved, a
 * link withdrawn or replaced. Never because MORE is open: the customer may be
 * paying at this moment, and what they pay is a right part. Answers how many
 * were closed.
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
