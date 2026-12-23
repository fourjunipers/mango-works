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
