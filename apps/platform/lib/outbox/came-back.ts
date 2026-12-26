import { createHmac, timingSafeEqual } from "node:crypto";
import { MESSAGE_TAG } from "./transport";
import { outboxKey } from "./config";

/**
 * The provider's report that an email came back, arrived, or was called spam
 * by its reader. Resend signs its reports as Svix does: HMAC-SHA256 of
 * "<id>.<time>.<body>" with the secret's base64 part.
 */

/** How old, or how far ahead, a report's time may be. */
const TOLERANCE_S = 5 * 60;

export function genuine(secret: string, body: string, headers: Headers, now = new Date()): boolean {
  const key = Buffer.from(/^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1] ?? "", "base64");
  const id = headers.get("svix-id");
  const time = headers.get("svix-timestamp") ?? "";
  if (key.length === 0 || !id || !/^\d{1,12}$/.test(time)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(time)) > TOLERANCE_S) return false;
  const right = createHmac("sha256", key).update(`${id}.${time}.${body}`).digest();
  return (headers.get("svix-signature") ?? "").split(" ").some((one) => {
    const [version, given = ""] = one.split(",");
    const bytes = Buffer.from(given, "base64");
    return version === "v1" && bytes.length === right.length && timingSafeEqual(bytes, right);
  });
}

/**
 * What a bounce means for the address, in Resend's words:
 * https://resend.com/docs/dashboard/emails/email-bounces (its types) and
 * https://resend.com/docs/webhooks/emails/bounced (where a report has them).
 * Lasting: no such address. Passing: a full mailbox, a message too large, or
 * the other side gave no reason. A word that isn't here counts as passing.
 */
const bounces: Record<string, boolean> = { Permanent: true, Transient: false, Temporary: false, Undetermined: false };
/** Resend itself refuses the address: https://resend.com/docs/webhooks/emails/suppressed */
const suppressions: Record<string, boolean> = { OnAccountSuppressionList: true };

export type CameBack = {
  id: number;
  to: string[];
  why: "returned" | "complained";
  /** The address itself is no good, or its reader wants none. */
  lasting: boolean;
  /** The provider's word for it, when it is one we don't know: for the log. */
  unknown?: string;
};
export type Report = CameBack | { id: number; arrived: true };

const judged = (known: Record<string, boolean>, word: unknown): Pick<CameBack, "lasting" | "unknown"> => {
  if (typeof word === "string" && Object.hasOwn(known, word)) return { lasting: known[word]! };
  // One plain word, or nothing of it: never an address in the log.
  return { lasting: false, unknown: typeof word === "string" && /^[A-Za-z]{1,40}$/.test(word) ? word : "unreadable" };
};

/** Which of our messages it is about; null: another event, or another environment's. */
export function reportOf(body: string, environment: string): Report | null {
  let event: {
    type?: unknown;
    data?: { to?: unknown; tags?: unknown; bounce?: { type?: unknown } | null; suppressed?: { type?: unknown } | null };
  } | null;
  try {
    event = JSON.parse(body);
  } catch {
    return null;
  }
  const { type, data } = event ?? {};
  if (typeof type !== "string" || !["email.bounced", "email.suppressed", "email.complained", "email.delivered"].includes(type)) return null;
  const tags = data?.tags;
  const tag = Array.isArray(tags)
    ? tags.find((t: { name?: unknown } | null) => t?.name === MESSAGE_TAG)?.value
    : (tags as Record<string, unknown> | null | undefined)?.[MESSAGE_TAG];
  const number = /-(\d{1,15})$/.exec(typeof tag === "string" ? tag : "")?.[1];
  const id = Number(number);
  if (!number || tag !== outboxKey(environment, id)) return null;
  if (type === "email.delivered") return { id, arrived: true };
  const to = Array.isArray(data?.to) ? data.to.filter((a): a is string => typeof a === "string") : [];
  if (type === "email.complained") return { id, to, why: "complained", lasting: true };
  return {
    id,
    to,
    why: "returned",
    ...(type === "email.bounced" ? judged(bounces, data?.bounce?.type) : judged(suppressions, data?.suppressed?.type)),
  };
}
