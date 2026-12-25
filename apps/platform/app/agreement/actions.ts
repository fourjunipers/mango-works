"use server";

import { cookies, headers } from "next/headers";
import { isLinkSecret, LINK_PATH, linkCookie, linkCookieOptions } from "@/lib/agreement/link";
import { agreementLinkConfig } from "@/lib/agreement/link-data";

/**
 * Keeps the secret the browser read from the address in its cookie. Not ok:
 * it is no secret (a link cut short), and an earlier link's cookie goes too,
 * so that one is never shown in its place. In a FormData, never as a plain
 * argument, as the invitation's (app/join/actions.ts).
 */
export async function keepAgreementLink(formData: FormData): Promise<{ ok: boolean }> {
  if (!agreementLinkConfig()) return { ok: false };
  const secret = formData.get("link");
  const jar = await cookies();
  if (!isLinkSecret(secret)) {
    jar.delete({ name: linkCookie, path: LINK_PATH });
    return { ok: false };
  }
  jar.set(linkCookie, secret, linkCookieOptions((await headers()).get("x-forwarded-proto")));
  return { ok: true };
}
