/** The delete page's screen and its refusals rendered to HTML, in English and Thai (react-dom/server). */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { deleteReasons, type DeleteCustomer, type DeleteRefusal } from "@/lib/customer-delete";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {}, refresh() {} }) }));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));
const { DeleteScreen, DeleteRefusalMessage, FilesLeft } = await import("./delete-screen");

type Locale = "en" | "th";
const render = (node: ReactNode, locale: Locale = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const ann: DeleteCustomer = { id: "c1", name: "Ann Demo", updatedAt: "x", doNotRent: false, archived: false, orders: 3 };
const screen = (more: Partial<DeleteCustomer> = {}, locale: Locale = "en") =>
  render(<DeleteScreen slug="bsr" read={{ ok: true, customer: { ...ann, ...more } }} />, locale);
const refused = (refusal: Partial<DeleteRefusal> & { reason: DeleteRefusal["reason"] }, locale: Locale = "en") =>
  render(<DeleteRefusalMessage slug="bsr" customerId="c1" refusal={{ ok: false, ...refusal }} onReload={() => {}} />, locale);

describe("the page", () => {
  it("who, how many orders, what goes, what stays, one tick, the button last", () => {
    const said = text(screen());
    expect(said).toContain("Ann Demo");
    expect(said).toContain("3 orders name this customer.");
    for (const word of ["Phone", "email", "LINE", "address", "notes", "tags", "language", "Moto Mangos", "Do not rent", "merged into this one", "The name and the nationality", "Every order and every payment", "What staff typed elsewhere"])
      expect(said, word).toContain(word);
    expect(said).toContain("This can't be undone.");
    expect(screen().match(/type="checkbox"/g)).toHaveLength(1);
    expect(said).toMatch(/I understand that this can't be undone Delete customer $/);
  });

  it("the passport number and the photos go too, with how many; file storage off: neither is named", () => {
    expect(text(screen({ photos: 2 }))).toContain("The passport number 2 document photos, from Google Drive too");
    expect(text(screen({ photos: 1 }))).toContain("1 document photo, from Google Drive too");
    expect(text(screen({ photos: 0 }))).toContain("The passport number");
    expect(text(screen({ photos: 0 }))).not.toContain("photo");
    expect(text(screen({ photos: 2 }, "th"))).toContain("รูปเอกสาร 2 รูป");
    expect(text(screen())).not.toMatch(/passport|photo/i);
  });

  it("afterwards: how many are still on their way, and where to see them", () => {
    const left = (count: number | null, locale: Locale = "en") => render(<FilesLeft slug="bsr" count={count} />, locale);
    expect(text(left(2))).toContain("2 photos are being deleted from Google Drive.");
    expect(text(left(1))).toContain("1 photo is being deleted from Google Drive.");
    expect(left(2)).toContain('href="/bsr/settings/files"');
    expect(left(2, "th")).toMatch(/[ก-๙]/);
    expect(left(0)).toBe("");
    // The list couldn't be read: said, never only "deleted".
    expect(text(left(null))).toContain("We couldn't check whether photos are still in Google Drive.");
    expect(left(null)).toContain('href="/bsr/settings/files"');
    expect(left(null, "th")).toMatch(/[ก-๙]/);
  });

  it("marked Do not rent: that the mark goes, and that nobody is warned; not said of anyone else", () => {
    expect(text(screen({ doNotRent: true }))).toContain("the shop won't be warned about this customer again. The name stays, but this customer can't be picked for an order any more.");
    expect(text(screen())).not.toContain("won't be warned");
  });

  it("only the button sends, and Enter in a tick can't press it: the form has nothing to submit", () => {
    expect(screen()).not.toContain('type="submit"');
  });

  it("Archive instead, only for one who isn't archived", () => {
    expect(text(screen())).toContain("Archive instead");
    expect(text(screen({ archived: true }))).not.toContain("Archive instead");
  });

  it("nothing can be ticked or pressed before the page is live, and the browser fills nothing in", () => {
    const html = screen();
    expect(html).toMatch(/<form[^>]*autoComplete="off"/i);
    const controls = html.match(/<(input|button)[^>]*>/g)!;
    expect(controls).toHaveLength(3);
    for (const control of controls) expect(control).toContain('disabled=""');
  });

  it("a name is text; Thai is Thai; no em dash in either", () => {
    for (const locale of ["en", "th"] as const) expect(screen({ name: "<img src=x>" }, locale)).not.toContain("<img");
    expect(text(screen({}, "th"))).toMatch(/ลบลูกค้า/);
    expect(JSON.stringify([en.Customers.delete, th.Customers.delete])).not.toContain("\u2014");
  });

  it("one that can't be deleted shows why, with no tick and no button", () => {
    const html = render(<DeleteScreen slug="bsr" read={{ ok: false, reason: "merged", mergedInto: "k1" }} />);
    expect(html).toContain('href="/bsr/customers/k1"');
    expect(html).not.toMatch(/<button|<input/);
  });

  it("a page that couldn't be read says so with Reload, and nothing of a delete", () => {
    const page = (locale: Locale) => text(render(<DeleteScreen slug="bsr" read={{ ok: false, reason: "read_failed" }} />, locale));
    expect(page("en").trim()).toBe("This customer couldn't be read. Try again. Reload");
    expect(page("th")).not.toMatch(/ลบ/);
  });
});

describe("refusals", () => {
  it("changed since: asks to look and to tick again, and promises no tick that is kept", () => {
    expect(text(refused({ reason: "stale" }))).toContain("Reload. Look at them again, then tick again.");
    expect(refused({ reason: "stale" }, "th")).toContain("ดูข้อมูลลูกค้าอีกครั้ง แล้วติ๊กใหม่");
    expect(JSON.stringify([en.Customers.delete.refusal, th.Customers.delete.refusal])).not.toMatch(/tick is kept|ช่องที่ติ๊กไว้จะยังอยู่/);
  });

  it("every reason has its words in both languages", () => {
    for (const reason of deleteReasons) {
      expect(text(refused({ reason })).length, reason).toBeGreaterThan(15);
      expect(refused({ reason }, "th"), reason).toMatch(/[ก-๙]/);
    }
  });

  it('"Nothing was deleted" is said only where it is known', () => {
    const known = ["stale", "invalid", "try_again", "has_open_orders", "deposit_held", "money_open", "server_error"];
    for (const reason of deleteReasons) {
      expect(/nothing was deleted/i.test(text(refused({ reason }))), reason).toBe(known.includes(reason));
      expect(text(refused({ reason, unsure: true })), reason).not.toMatch(/nothing was deleted/i);
      expect(refused({ reason, unsure: true }, "th"), reason).not.toContain("ยังไม่มีการลบ");
    }
  });

  it("no answer, or unsure: may have been deleted, and the customer to look at", () => {
    for (const refusal of [{ reason: "no_answer" }, { reason: "try_again", unsure: true }, { reason: "not_allowed", unsure: true }] as const) {
      expect(text(refused(refusal))).toContain("may have been deleted: look at the customer before you try again");
      expect(refused(refusal)).toMatch(/href="\/bsr\/customers\/c1"[^>]*target="_blank"|target="_blank"[^>]*href="\/bsr\/customers\/c1"/);
      expect(refused(refusal, "th")).toContain("อาจถูกลบแล้ว");
    }
    expect(text(refused({ reason: "not_allowed", unsure: true }))).toContain("Only the shop's owner");
  });

  it("the orders as links with their state or amounts, how many more, and what to do first", () => {
    const open = refused({ reason: "has_open_orders", open: { count: 52, orders: [{ id: "o1", number: 1007, status: "held" }, { id: "o2", number: 8, status: "mixed" }, { id: "o3", number: 9, status: null }] } });
    expect(open).toContain('href="/bsr/orders/o1"');
    expect(open).toContain('target="_blank"');
    expect(text(open)).toContain("52 orders are still open");
    expect(text(open)).toMatch(/Order #1007 .*Held/);
    expect(text(open)).toContain("And 49 more orders.");
    expect(text(open)).toContain("cancel what won't go ahead");
    const held = refused({ reason: "deposit_held", deposits: { count: 1, orders: [{ id: "o1", number: 7, currency: "JPY", deposit: 3000, hold: 0 }] } });
    expect(text(held)).toMatch(/Order #7 .*¥3,000/);
    expect(text(held)).not.toContain("more order");
    expect(text(held)).not.toMatch(/card: |¥0/);
  });

  it("Reload only when stale or not read", () => {
    for (const reason of deleteReasons) expect(refused({ reason }).includes("<button"), reason).toBe(reason === "stale" || reason === "read_failed");
  });
});
