"use server";

import { headers } from "next/headers";
import { getLocale } from "next-intl/server";
import { bookFromPage, type PageAnswer } from "@mango/booking/booking-page";
import { bookingPageConfig } from "@/lib/booking-page-config";
import { sendSoon } from "@/lib/outbox/soon";
import { readDetails, readRequest, type BookRequest } from "@/lib/booking-page-form";

/**
 * "Book". Anybody can call this, so nothing sent is trusted: the shop comes
 * from its address, the price is only compared, and the database asks every
 * rule again. An error says nothing of what was typed.
 */
export async function bookAction(sent: BookRequest): Promise<PageAnswer> {
  const config = bookingPageConfig();
  const request = readRequest(sent);
  const typed = request && readDetails(request.details);
  if (!config || !request || !typed?.ok) return { ok: false, reason: "ask" };
  const { shop, key, times, bike, bikes, extras, seen } = request;
  const answer = await bookFromPage(
    {
      shop, key, times, bike, bikes, extras, seen,
      customer: { ...typed.details, language: (await getLocale()) === "th" ? "th" : "en" },
      // Netlify sets this on every request, over whatever a caller sent.
      // Missing: everybody together shares one address's limit.
      address: (await headers()).get("x-nf-client-connection-ip") ?? "",
    },
    config,
  );
  if (answer.ok) sendSoon();
  return answer;
}
