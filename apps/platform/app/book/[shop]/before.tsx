"use client";

import { useSyncExternalStore } from "react";
import type { PageRead } from "@mango/booking/booking-page";
import { bookedBefore, phoneStore } from "@/lib/booking-page-memory";
import { Done } from "./done";

const never = () => () => undefined;

/** Booked from this phone within the day: the code once more, on top. */
export function Before({ shop, currency, place }: { shop: string; currency: string; place: PageRead["place"] }) {
  const kept = useSyncExternalStore(
    never,
    () => JSON.stringify(bookedBefore(phoneStore(), shop, Date.now())),
    () => "null",
  );
  const booked = JSON.parse(kept) as ReturnType<typeof bookedBefore>;
  return booked && <Done booked={booked} currency={currency} place={place} again />;
}
