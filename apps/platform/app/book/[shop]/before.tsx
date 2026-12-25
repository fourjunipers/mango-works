"use client";

import { useSyncExternalStore } from "react";
import type { PageRead } from "@mango/booking/booking-page";
import { bookedBefore, payingBefore, phoneStore } from "@/lib/booking-page-memory";
import { AfterPaying } from "./after-paying";

const never = () => () => undefined;
/** The key this phone keeps of a booking it went to pay for, else of its last one booked. */
const keptKey = (shop: string) =>
  payingBefore(phoneStore(), shop, Date.now()) ?? bookedBefore(phoneStore(), shop, Date.now());

/** Booked, or sent to pay, from this phone within the day: how it stands now, on top. The server is asked first. */
export function Before({ shop, currency, place }: { shop: string; currency: string; place: PageRead["place"] }) {
  const key = useSyncExternalStore(never, () => keptKey(shop), () => null);
  return key && (
    <AfterPaying key={key} shop={shop} payKey={key} came="again" back={`/book/${shop}`} currency={currency} place={place} />
  );
}
