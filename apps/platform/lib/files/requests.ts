import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "@mango/db/platform-server";
import { createPublicClient } from "@mango/db/public";
import { mustSignInAgain } from "@/lib/fresh-session";
import { getMemberships, getUser } from "@/lib/session";
import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";

/**
 * What the routes of file storage share (app/api/storage/**): who is asking,
 * and the two database clients. Server only.
 */

/** "Nothing here": what every route answers while file storage is off. */
export const notHere = () => new Response(null, { status: 404, headers: { "cache-control": "no-store" } });

export const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

/** The signed-in person, on schema platform. */
export const memberDb = async () => (await createClient()) as unknown as FilesDb;

/** Our server with no person, on schema public: for the functions that check the secret. */
export const serverDb = () => createPublicClient().schema("public") as unknown as FilesDb;

/**
 * A POST from our own pages only: the browser's Origin header must be the
 * site's own address (MW_SITE_URL). A form on another site can't send one.
 */
export const fromOurSite = (request: Request, config: FilesConfig) =>
  request.headers.get("origin") === config.siteUrl;

/** The shop named in a POST's JSON body ({"shop": "<slug>"}), or null. */
export async function shopOf(request: Request): Promise<string | null> {
  try {
    const body: unknown = await request.json();
    const shop = (body as { shop?: unknown } | null)?.shop;
    return typeof shop === "string" && /^[a-z0-9-]{1,80}$/.test(shop) ? shop : null;
  } catch {
    return null;
  }
}

/**
 * The owner of the shop at `slug`, freshly signed in; or the answer to send.
 * A shop the person is not the owner of is "nothing here", like a shop that
 * does not exist. The database checks the role again.
 */
export async function freshOwner(slug: string): Promise<{ tenantId: string } | Response> {
  const user = await getUser();
  if (!user) return answer({ ok: false, reason: "signed_out" }, 401);
  const membership = (await getMemberships()).find((m) => m.tenant.slug === slug);
  if (!membership || membership.role !== "owner") return notHere();
  const again = await mustSignInAgain();
  if (again === "unavailable") return answer({ ok: false, reason: "try_again" }, 503);
  if (again) return answer({ ok: false, reason: "sign_in_again" }, 401);
  return { tenantId: membership.tenant.id };
}

/** Two texts compared in constant time, by their SHA-256. */
export function sameText(a: string, b: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text, "utf8").digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * A member of the shop at `slug`, signed in; or the answer to send. A shop
 * the person is not in is "nothing here". Which roles may do what is the
 * database's to say; this only finds the shop.
 */
export async function memberOf(slug: string): Promise<{ tenantId: string } | Response> {
  const user = await getUser();
  if (!user) return answer({ ok: false, reason: "signed_out" }, 401);
  const membership = (await getMemberships()).find((m) => m.tenant.slug === slug);
  if (!membership) return notHere();
  return { tenantId: membership.tenant.id };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
export const isSlug = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9-]{1,80}$/.test(value);

/** The status a refusal is answered with. */
export function statusOf(reason: string): number {
  switch (reason) {
    case "not_allowed":
      return 403;
    case "not_found":
    case "not_in_drive":
      return 404;
    case "bad_input":
    case "not_a_photo":
    case "not_redrawn":
      return 400;
    case "too_big":
      return 413;
    case "customer_merged":
    case "customer_deleted":
    case "not_connected":
    case "not_marked":
    case "just_sent":
    case "deleted":
    case "checks_failed":
    case "drive_full":
      return 409;
    default:
      return 503;
  }
}
