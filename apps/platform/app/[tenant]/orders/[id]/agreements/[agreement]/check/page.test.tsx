/** Check and save, as the server draws it when the record is there, gone, or couldn't be read. */
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import { annaDetails } from "@/lib/agreement/fixtures";

const world = vi.hoisted(() => ({ record: {} as object }));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: never) => createTranslator({ locale: "en", messages: en, namespace }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("./actions", () => ({ saveChecked: async () => ({ ok: true }) }));
vi.mock("@/lib/access", () => ({ requireTab: async () => ({ membership: { tenant: { id: "t1" } } }) }));
vi.mock("@/lib/agreement/check-data", () => ({ readCheckRecord: async () => world.record }));
vi.mock("@/lib/agreement/order-data", () => ({
  readAgreement: async () => ({
    ok: true,
    agreement: { id: "a1", order_id: "o1", customer_id: "c1", answer: "no", to_check: true, differs: ["phone"], details: annaDetails },
  }),
}));
import CheckAgreementPage from "./page";

const draw = async () =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      {await CheckAgreementPage({ params: Promise.resolve({ tenant: "shop", id: "o1", agreement: "a1" }) } as never)}
    </NextIntlClientProvider>,
  ).replaceAll("&#x27;", "'");
beforeEach(() => {
  world.record = {
    read: true,
    record: { id: "c1", updated_at: "t", full_name: "Anna", nationality: "SE", phone: "+66811111111", email: null, local_address: null },
  };
});

it("the record there: both phones, and Done", async () => {
  const html = await draw();
  for (const text of ["+66811111111", annaDetails.phone, "check-done"]) expect(html).toContain(text);
});
it("merged or deleted: said", async () => {
  world.record = { read: true, record: null };
  expect(await draw()).toContain("merged or deleted");
});
it("couldn't be read: load again, no Done, and never 'merged or deleted'", async () => {
  world.record = { read: false };
  const html = await draw();
  expect(html).toContain("This customer's record couldn't be read. Load the page again.");
  expect(html).not.toContain("merged or deleted");
  expect(html).not.toContain("check-done");
});
