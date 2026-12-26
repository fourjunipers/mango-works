"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getLocale } from "next-intl/server";
import { paymentEngine } from "@/lib/payments/engine";
import { isLinkSecret, LINK_BACK, LINK_PATH, pressLink } from "@/lib/payments/link";
import { payingVisitor } from "@/lib/payments/visitor";
import { LINK_COOKIE } from "./cookie";

/**
 * "Pay": to a page of the provider, the same one however often it is pressed.
 * Which link it was stays in this browser, for the way back: the provider is
 * told only /pay/link/back.
 */
export async function payAction(form: FormData): Promise<void> {
  const secret = form.get("link");
  const engine = paymentEngine();
  if (!engine || !isLinkSecret(secret)) redirect(LINK_BACK);
  const pressed = await pressLink(engine, secret, await getLocale(), await payingVisitor(engine.config));
  if (pressed.ok) {
    (await cookies()).set(LINK_COOKIE, secret, {
      httpOnly: true,
      sameSite: "lax",
      secure: engine.config.siteUrl.startsWith("https:"),
      path: LINK_PATH,
      maxAge: 24 * 60 * 60,
    });
    redirect(pressed.address);
  }
  // The page reads the link anew and says what is true.
  redirect(`${LINK_PATH}/${secret}${pressed.reason === "look_again" ? "" : `?${pressed.reason}`}`);
}
