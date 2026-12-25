import "server-only";
import type { PageDeps } from "@mango/booking/booking-page";
import { bookingPageConfig } from "./booking-page-config";

/** What the page's three calls work with, or null where booking pages are closed. */
export function bookingPageDeps(): PageDeps | null {
  const config = bookingPageConfig();
  // The engine comes with the join.
  return config && { ...config, pay: null };
}
