import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";

/** The customer's side of a payment link: no staff app around it, and only its own words. */
export default async function PayLinkLayout({ children }: LayoutProps<"/pay/link">) {
  const { PayLink } = await getMessages();
  return (
    <NextIntlClientProvider messages={{ PayLink }}>
      <main className="mx-auto flex min-h-[70svh] w-full max-w-md flex-col justify-center gap-4 px-4 py-10 text-center">
        {children}
      </main>
    </NextIntlClientProvider>
  );
}
