/** The customer's delete page and the shop's papers. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import type { MissingTaxPapers, PapersRead } from "@/lib/papers-data";
import type { DeleteRead } from "@/lib/customer-delete";
import { DeleteScreen } from "@/components/customer/delete-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));

const read: DeleteRead = {
  ok: true,
  customer: { id: "c1", name: "Anna", updatedAt: "2026-12-24T00:00:00Z", doNotRent: false, archived: true, orders: 2 },
};
const draw = (papers: PapersRead<MissingTaxPapers> | null, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="Asia/Bangkok">
      <DeleteScreen slug="bsr" read={read} papers={papers} />
    </NextIntlClientProvider>,
  );
const some = (count: number, on = true): PapersRead<MissingTaxPapers> => ({
  kind: "ready",
  data: { on, count, orders: count ? [{ id: "o1", number: 1042 }] : [] },
});
const STAY = "Tax papers already issued keep the name, address and tax ID, because the law asks for it.";

describe("deleting a customer whose tax paper is missing", () => {
  it("warns in the plan's words, with the way to the order and to Papers", () => {
    const html = draw(some(1));
    expect(html).toContain("1 tax paper is still missing. Make it first.");
    expect(html).toContain('href="/bsr/orders/o1"');
    expect(html).toContain('href="/bsr/papers"');
    expect(html).toContain(STAY);
    expect(draw(some(2))).toContain("2 tax papers are still missing. Make them first.");
    expect(draw(some(1), "th")).toContain("ยังไม่มีเอกสารภาษี 1 รายการ ออกเอกสารก่อน");
  });

  it("none missing: no warning, only what stays; papers off: not a word", () => {
    expect(draw(some(0))).not.toContain("delete-papers\"");
    expect(draw(some(0))).toContain(STAY);
    expect(draw(some(0, false))).not.toContain(STAY);
    expect(draw(null)).not.toContain(STAY);
  });

  it("not knowing is said, never taken for none", () => {
    expect(draw({ kind: "failed" })).toContain("can&#x27;t be read right now. Look at Papers first.");
  });
});
