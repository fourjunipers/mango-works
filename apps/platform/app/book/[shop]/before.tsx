"use client";

import { useSyncExternalStore } from "react";
import type { PageRead } from "@mango/booking/booking-page";
import { bookedBefore, phoneStore } from "@/lib/booking-page-memory";
import { AfterPaying, keptKey } from "./after-paying";
import { Done } from "./done";

const never = () => () => undefined;

/** Booked from this phone within the day: the code once more, on top. Or how one stands that it went to pay for. */
export function Before({ shop, currency, place }: { shop: string; currency: string; place: PageRead["place"] }) {
  const kept = useSyncExternalStore(
    never,
    () => JSON.stringify(bookedBefore(phoneStore(), shop, Date.now())),
    () => "null",
  );
  const paying = useSyncExternalStore(never, () => keptKey(shop), () => null);
  const booked = JSON.parse(kept) as ReturnType<typeof bookedBefore>;
  if (paying)
    return <AfterPaying shop={shop} payKey={paying} came="again" back={`/book/${shop}`} currency={currency} place={place} />;
  return booked && <Done booked={booked} currency={currency} place={place} again />;
}
