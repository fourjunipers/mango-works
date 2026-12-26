import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";

/**
 * The customer's side of a rental agreement's link: no staff app around it,
 * and only its own words. The agreement itself brings its own, in the
 * language it is signed in (components/agreement/customer-page.tsx).
 */
export default async function AgreementLinkLayout({ children }: LayoutProps<"/agreement">) {
  const { AgreementLink } = await getMessages();
  return <NextIntlClientProvider messages={{ AgreementLink }}>{children}</NextIntlClientProvider>;
}
