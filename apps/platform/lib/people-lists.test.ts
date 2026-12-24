/** The lists of the team on the Cash page and in the sales report: somebody with neither a name nor an email is in them. */
import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";

let locale: "en" | "th" = "en";
type Row = { membership_id: string; user_id: string; name: string | null; email: string | null };
let rows: Row[] = [];

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale,
      messages: locale === "en" ? en : th,
      namespace: namespace as never,
    }),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({ rpc: async () => ({ data: rows, error: null }) }),
}));

const { getPeople } = await import("./cash-data");
const { getReportPeople } = await import("./report-access");

const row = (n: string, name: string | null, email: string | null): Row => ({
  membership_id: `m-${n}`,
  user_id: `u-${n}`,
  name,
  email,
});

beforeEach(() => {
  locale = "en";
  rows = [
    row("1", null, null),
    row("2", "Som", "som@shop.test"),
    row("3", " ", " "),
    row("4", null, "nok@shop.test"),
    row("5", "Anna", null),
  ];
});

describe("getPeople(), the Cash page", () => {
  it("two people with neither a name nor an email: listed last, as No name yet", async () => {
    expect(await getPeople("t-1")).toEqual([
      { id: "u-5", name: "Anna" },
      { id: "u-4", name: "nok@shop.test" },
      { id: "u-2", name: "Som" },
      { id: "u-1", name: "No name yet" },
      { id: "u-3", name: "No name yet" },
    ]);
  });

  it("in Thai", async () => {
    locale = "th";
    expect((await getPeople("t-1")).at(-1)).toEqual({ id: "u-3", name: "ยังไม่มีชื่อ" });
  });
});

it("getReportPeople(): the same order, and \"\" for the filter to word", async () => {
  expect((await getReportPeople("t-1"))?.map((p) => [p.id, p.name])).toEqual([
    ["u-5", "Anna"],
    ["u-4", "nok@shop.test"],
    ["u-2", "Som"],
    ["u-1", ""],
    ["u-3", ""],
  ]);
});
