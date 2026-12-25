"use server";

import { headers } from "next/headers";
import { getLocale } from "next-intl/server";
import { bookFromPage, type PageAnswer } from "@mango/booking/booking-page";
import { standingOf, stopPaying, type PageStanding } from "@mango/booking/page-pay";
import { bookingPageDeps } from "@/lib/booking-page-pay";
import { isId, isShop, readDetails, readRequest, type BookRequest } from "@/lib/booking-page-form";

/**
 * "Book". Anybody can call this, so nothing sent is trusted: the shop comes
 * from its address, the price is only compared, and the database asks every
 * rule again. An error says nothing of what was typed.
 */
export async function bookAction(sent: BookRequest): Promise<PageAnswer> {
  const deps = bookingPageDeps();
  const request = readRequest(sent);
  const typed = request && readDetails(request.details);
  if (!deps || !request || !typed?.ok) return { ok: false, reason: "ask" };
  const { shop, key, times, bike, bikes, extras, seen, before } = request;
  return bookFromPage(
    {
      shop, key, times, bike, bikes, extras, seen, before,
      customer: { ...typed.details, language: (await getLocale()) === "th" ? "th" : "en" },
      // Netlify sets this on every request, over whatever a caller sent.
      // Missing: everybody together shares one address's limit.
      address: (await headers()).get("x-nf-client-connection-ip") ?? "",
    },
    deps,
  );
}

/**
 * How the booking with this key stands: screen 3, back from the payment page.
 * The key is random and the customer's own; one that nobody has, one of another
 * shop and one older than a day have the same answer.
 */
export async function standingAction(shop: string, key: string): Promise<PageStanding> {
  const deps = bookingPageDeps();
  if (!deps || !isShop(shop) || !isId(key)) return { state: "not_found" };
  return standingOf(shop, key, deps);
}

/** "Back" on the payment page: closed there first, then the bike is let go. Then how it stands. */
export async function stopAction(shop: string, key: string): Promise<PageStanding> {
  const deps = bookingPageDeps();
  if (!deps || !isShop(shop) || !isId(key)) return { state: "not_found" };
  await stopPaying(shop, key, deps);
  return standingOf(shop, key, deps);
}
