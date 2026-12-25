import "server-only";
import type { Language } from "./form";

/** The customer page's messages in the language of the terms, whatever the device's is. */
export async function pageMessages(language: Language): Promise<Record<string, unknown>> {
  return (await import(`../../messages/${language}.json`)).default.AgreementPage;
}

/**
 * The same page on the customer's own phone: nobody of the shop stands beside
 * it, so what says "tell the staff" says something else there.
 */
export async function linkPageMessages(language: Language): Promise<Record<string, unknown>> {
  const page = (await import(`../../messages/${language}.json`)).default.AgreementPage;
  return { ...page, notRight: page.link.notRight, said: { ...page.said, ...page.link.said } };
}
