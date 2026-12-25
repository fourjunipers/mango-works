import "server-only";
import type { Language } from "./form";

/** The customer page's messages in the language of the terms, whatever the device's is. */
export async function pageMessages(language: Language): Promise<Record<string, unknown>> {
  return (await import(`../../messages/${language}.json`)).default.AgreementPage;
}
