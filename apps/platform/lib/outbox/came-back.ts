import { createHmac, timingSafeEqual } from "node:crypto";
import { MESSAGE_TAG } from "./transport";
import { outboxKey } from "./config";

/**
 * The provider's report that an email came back, or that its reader called it
 * spam. Resend signs its reports as Svix does: HMAC-SHA256 of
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

export type Report = { id: number; to: string[]; why: "returned" | "complained" };

/** Which of our messages it is about; null: another event, or another environment's. */
export function reportOf(body: string, environment: string): Report | null {
  let event: { type?: unknown; data?: { to?: unknown; tags?: unknown } } | null;
  try {
    event = JSON.parse(body);
  } catch {
    return null;
  }
  const why = event?.type === "email.bounced" ? "returned" : event?.type === "email.complained" ? "complained" : null;
  if (!why) return null;
  const tags = event?.data?.tags;
  const tag = Array.isArray(tags)
    ? tags.find((t: { name?: unknown } | null) => t?.name === MESSAGE_TAG)?.value
    : (tags as Record<string, unknown> | null | undefined)?.[MESSAGE_TAG];
  const number = /-(\d{1,15})$/.exec(typeof tag === "string" ? tag : "")?.[1];
  const id = Number(number);
  if (!number || tag !== outboxKey(environment, id)) return null;
  const to = event?.data?.to;
  return { id, why, to: Array.isArray(to) ? to.filter((a): a is string => typeof a === "string") : [] };
}
