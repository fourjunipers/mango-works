import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { Typing } from "./typing";

/**
 * A shop's own booking page, for its customers: no staff app around it, no
 * service worker, and only its own words. What is typed lives in Typing, so
 * looking at another bike loses nothing of it.
 */
export default async function BookLayout({ children }: LayoutProps<"/book/[shop]">) {
  const { Book } = await getMessages();
  return (
    <NextIntlClientProvider messages={{ Book }}>
      <main className="mx-auto w-full max-w-xl px-4 py-6">
        <Typing>{children}</Typing>
      </main>
    </NextIntlClientProvider>
  );
}
