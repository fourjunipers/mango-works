/** getMemberNames(): "who did it" on the history screens and the stock ledger. */
import { createTranslator } from "next-intl";
import { expect, it, vi } from "vitest";
import en from "../messages/en.json";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async () => ({
      data: [
        { user_id: "u-1", name: "Ploy", email: "ploy@shop.test" },
        { user_id: "u-2", name: " ", email: "nok@shop.test" },
        { user_id: "u-3", name: null, email: null },
      ],
      error: null,
    }),
  }),
}));

const { getMemberNames } = await import("./fleet-data");

it("the name, else the email, else No name yet; someone not in the team has no entry", async () => {
  const names = await getMemberNames("t-1");
  expect(names.get("u-1")).toBe("Ploy");
  expect(names.get("u-2")).toBe("nok@shop.test");
  expect(names.get("u-3")).toBe("No name yet");
  expect(names.has("u-left")).toBe(false);
});
