import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";

/**
 * The staff app's words for the browser. The root layout sends none, so each
 * part of the app outside a shop has a layout that is this; a shop's pages
 * have them from app/[tenant]/layout.tsx, with the shop's time zone.
 */
export function Words({ children }: { children: ReactNode }) {
  return <NextIntlClientProvider>{children}</NextIntlClientProvider>;
}
