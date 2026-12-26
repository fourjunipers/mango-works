/**
 * The rental agreement by link (the plan customer-page.md, chapter 8). Pure.
 *
 * The link's secret stands after the # of the address, which a browser sends
 * to nobody. From there it goes into a cookie only the server reads, and
 * from the cookie into the body of a database call. Never into a path, a
 * query, a log line or an answer.
 */
import { offerOf, type Offer } from "./offer";
import { answerOf, notKnown, readSigned, refusal, type Answer, type DbAnswer, type SignedPage } from "./sign";

export const LINK_PATH = "/agreement";
export const READ_PATH = "/agreement/read";
export const LINK_SIGN_PATH = "/agreement/sign";
export const linkCookie = "mw-agreement-link";

/** 32 random bytes in hex, as make_agreement_link() gives them. */
export const isLinkSecret = (value: unknown): value is string =>
  typeof value === "string" && value.length === 64 && /^[0-9a-f]+$/.test(value);

/** What staff share. */
export const linkText = (origin: string, secret: string) => `${origin}${LINK_PATH}#${secret}`;

/**
 * `proto` is x-forwarded-proto. Secure unless the page came over plain http
 * (a build on this machine). Four hours: time to read in peace; after that
 * the link in the chat opens it again.
 */
export function linkCookieOptions(proto: string | null) {
  return {
    path: LINK_PATH,
    maxAge: 4 * 60 * 60,
    httpOnly: true,
    sameSite: "lax",
    secure: proto?.split(",", 1)[0].trim() !== "http",
  } as const;
}

/**
 * What the page sends: what is on it, and the mark of the link it was opened
 * with (link-data.ts), because the cookie may be another link's by now.
 */
export function readLinkRequest(text: string): { link: string; request: SignedPage } | null {
  const read = readSigned(text, ["link"]);
  return read && isLinkSecret(read.where.link) ? { link: read.where.link, request: read.page } : null;
}

/** The offer with "1", "2", … for the rentals' ids: they only say what belongs together. */
export function withoutIds(offer: Offer): Offer {
  const names = new Map<string, string>();
  const name = (id: string) => {
    if (!names.has(id)) names.set(id, String(names.size + 1));
    return names.get(id)!;
  };
  const bare = <T extends { rental_id: string | null }>(one: T): T =>
    one.rental_id === null ? one : { ...one, rental_id: name(one.rental_id) };
  const { order } = offer;
  return {
    ...offer,
    order: { ...order, bikes: order.bikes.map(bare), others: order.others.map(bare), lines: order.lines.map(bare) },
  };
}

/** What stands behind a link, for the pages. `failed`: we couldn't ask. */
export type LinkState = { state: "open"; offer: Offer } | { state: "signed" | "over" | "try_later" | "failed" };

export function linkStateOf({ data, error }: DbAnswer): LinkState {
  const said = (error ? null : data) as { ok?: unknown; state?: unknown; reason?: unknown } | null;
  if (said?.ok === true && said.state === "signed") return { state: "signed" };
  if (said?.ok === true && said.state === "open") {
    const offer = offerOf(said);
    return offer ? { state: "open", offer: withoutIds(offer) } : { state: "failed" };
  }
  if (said?.ok === false && (said.reason === "over" || said.reason === "try_later")) return { state: said.reason };
  return { state: "failed" };
}

/** The database's answer to Sign, in the words the page understands (answer.ts). */
export function linkAnswerOf(answer: DbAnswer): Answer {
  // Our own server's secret: the customer can't sign in, only ask the shop.
  if (answer.error) return answer.error.code === "42501" ? refusal(403, "not_allowed") : answerOf(answer);
  const said = answer.data as { ok?: unknown; reason?: unknown; offer?: unknown } | null;
  if (said?.ok === true) return { status: 200, body: { ok: true, id: "", differs: [] } };
  switch (said?.reason) {
    case "over":
    case "try_later":
      return refusal(200, "over");
    case "order_changed":
      return refusal(200, "order_changed");
    case "bad_input":
      return refusal(400, "bad_input");
    case "terms_changed": {
      const offer = offerOf(said.offer);
      return offer ? refusal(200, "terms_changed", { offer: withoutIds(offer) }) : notKnown;
    }
    default:
      return answerOf(answer);
  }
}
