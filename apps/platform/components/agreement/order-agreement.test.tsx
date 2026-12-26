/** The Agreement card and the pickup form's line, in each state an order can be in. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import type { OrderAgreements, SignedAgreement } from "@/lib/agreement/signed";
import { AgreementCard, PickupAgreement, type OrderAgreementProps } from "./order-agreement";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), unstable_rethrow: () => {} }));

const signed: SignedAgreement = {
  id: "a2", signed_at: "2026-12-24T17:30:00.000Z", language: "en", version: 3, signed_by: "Anna Berg", given_by_name: "Somchai",
  answer: "no", starts_at: "2026-12-25T03:00:00.000Z", ends_at: "2026-12-28T03:00:00.000Z", total: 90000, currency: "THB", decimals: 2,
  differs: [], to_check: false, erased: false, way: "device", withdrawn_at: null, withdrawn_by_name: null,
};
const read = (more: Partial<Extract<OrderAgreements, { read: true }>> = {}): OrderAgreements => ({
  read: true, agreements: [], refused: null, noPlate: [], languages: ["en"], nameOnOrder: "Anna Berg", link: null, sends: false, mayErase: false, ...more,
});
const add = () => {};
function draw(agreements: OrderAgreements | null, more: Partial<OrderAgreementProps> = {}) {
  const props = { slug: "shop", orderId: "o1", timeZone: "Asia/Bangkok", agreements, pickedUp: false, ...more };
  const html = (node: React.ReactNode) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
        {node}
      </NextIntlClientProvider>,
    ).replaceAll("&#x27;", "'");
  return { card: html(<AgreementCard {...props} />), pickup: html(<PickupAgreement {...props} />) };
}

describe("the Agreement card and the pickup line", () => {
  it("a shop without terms: nothing at all", () => {
    expect(draw(null)).toEqual({ card: "", pickup: "" });
  });
  it("nothing signed: said, with Give", () => {
    const { card, pickup } = draw(read());
    expect(card).toContain("Not signed yet");
    expect(pickup).toContain("No signed agreement");
    for (const html of [card, pickup]) expect(html).toContain("Give to customer");
  });
  it("signed: by whom, when in the shop's time, who gave it, dates, total, the answer; Give stays on the card", () => {
    const { card, pickup } = draw(read({ agreements: [signed] }));
    for (const text of ["Signed by Anna Berg", "Signed 25 December 2026, 00:30", "Given by Somchai", "25 December 2026, 10:00 to 28 December 2026, 10:00", "900.00", "Cover: No", "Give to customer", "/shop/orders/o1/agreements/a2"])
      expect(card).toContain(text);
    expect(card).not.toContain("To check");
    expect(pickup).toContain("Signed by Anna Berg");
    expect(pickup).toContain("Cover: No");
    expect(pickup).not.toContain("Give to customer");
  });
  it("to check: said, with the way there", () => {
    const { card } = draw(read({ agreements: [{ ...signed, to_check: true }] }));
    expect(card).toContain("To check");
    expect(card).toContain("/shop/orders/o1/agreements/a2/check");
  });
  it("an older one that was signed again has no mark any more; the newest keeps its own", () => {
    const old = { ...signed, id: "a1", signed_by: "Ben Carter", to_check: true };
    expect(draw(read({ agreements: [signed, old] })).card).not.toContain("To check");
    const { card } = draw(read({ agreements: [{ ...signed, to_check: true }, old] }));
    expect(card.match(/To check/g)).toHaveLength(1);
    expect(card.indexOf("To check")).toBeLessThan(card.indexOf("Signed before"));
  });
  it("Show PDF for every signed one; to sign by hand in the terms' languages, only while nobody signed and one can be given", () => {
    const both = draw(read({ agreements: [signed, { ...signed, id: "a1" }] })).card;
    for (const id of ["a1", "a2"]) expect(both).toContain(`/shop/orders/o1/agreement/${id}/pdf`);
    expect(both).not.toContain("to-sign");
    const none = draw(read({ languages: ["en", "th"] })).card;
    for (const one of ["en", "th"]) expect(none).toContain(`/shop/orders/o1/agreement/to-sign/pdf?language=${one}`);
    expect(draw(read()).card.match(/to-sign/g)).toHaveLength(1);
    expect(draw(read({ refused: "no_customer", languages: [] })).card).not.toContain("to-sign");
  });
  it("the newest counts; one before it stays readable; a shop without the question says nothing of cover", () => {
    const { card, pickup } = draw(read({ agreements: [{ ...signed, answer: "not_asked" }, { ...signed, id: "a1", signed_by: "Ben Carter" }] }));
    expect(card.indexOf("Anna Berg")).toBeLessThan(card.indexOf("Signed before"));
    expect(card.indexOf("Signed before")).toBeLessThan(card.indexOf("Ben Carter"));
    expect(card).toContain("/shop/orders/o1/agreements/a1");
    expect(pickup).not.toContain("Ben Carter");
    expect(card + pickup).not.toContain("Cover:");
  });
  it("no customer: Add customer in Give's place; none can be added: the sentence and no button", () => {
    const can = draw(read({ refused: "no_customer" }), { onAddCustomer: add });
    for (const html of [can.card, can.pickup]) {
      expect(html).toContain("Add customer");
      expect(html).not.toContain("Give to customer");
    }
    const out = draw(read({ refused: "no_customer" }), { pickedUp: true });
    for (const html of [out.card, out.pickup]) {
      expect(html).toContain("This order has no customer, and one can't be added after pickup.");
      expect(html).not.toContain("<button");
    }
  });
  it("canceled, or the customer deleted: why, and no button", () => {
    for (const [refused, text] of [["order_canceled", "This order is canceled"], ["customer_deleted", "customer was deleted"], ["not_known_yet", "No agreement can be given"]] as const) {
      const { card } = draw(read({ refused }));
      expect(card).toContain(text);
      expect(card).not.toContain("<button");
    }
  });
  it("not read: said, never 'not signed'", () => {
    const { card, pickup } = draw({ read: false });
    for (const html of [card, pickup]) {
      expect(html).toContain("couldn't be read");
      expect(html).not.toMatch(/Not signed|No signed/);
    }
  });
});

describe("the link to the customer's phone", () => {
  const link = { id: "l1", state: "open", until: "2026-12-26T03:00:00.000Z", made_at: "2026-12-25T03:00:00.000Z", made_by_name: "Somchai" } as const;
  const byLink: SignedAgreement = { ...signed, way: "link" };

  it("without the server's setting: no word of it, on the card and in the pickup form", () => {
    for (const html of Object.values(draw(read({ link })))) expect(html).not.toMatch(/phone|link/i);
  });
  it("beside Give on the card, and not in the pickup form; not once a bike is out, nor when none can be given", () => {
    const { card, pickup } = draw(read({ sends: true }));
    expect(card).toContain("Send to the customer's phone");
    expect(card.indexOf("Give to customer")).toBeLessThan(card.indexOf("Send to the customer"));
    expect(pickup).not.toContain("Send to the customer");
    expect(draw(read({ sends: true }), { pickedUp: true }).card).not.toContain("Send to the customer");
    expect(draw(read({ sends: true, refused: "order_canceled" })).card).not.toContain("Send to the customer");
  });
  it("an open link: until when, in the shop's time, with Withdraw; an ended one: why, without it", () => {
    const { card } = draw(read({ sends: true, link }));
    expect(card).toContain("The link works until 26 December 2026, 10:00");
    expect(card).toContain("Withdraw");
    for (const [state, words] of [["withdrawn", "withdrawn"], ["expired", "run out"], ["pickup", "run out"], ["refused", "wrong tries"], ["customer", "another customer"], ["maker", "no longer works"]] as const) {
      const ended = draw(read({ sends: true, link: { ...link, state } })).card;
      expect(ended, state).toContain(words);
      expect(ended, state).not.toContain("Withdraw<");
    }
    for (const state of ["signed", "newer", "replaced", "order"] as const)
      expect(draw(read({ sends: true, link: { ...link, state } })).card, state).not.toMatch(/The link|Withdraw</);
  });
  it("signed by another name than the order's: both names in red, on the card and in the pickup form", () => {
    const wrong = draw(read({ agreements: [{ ...byLink, signed_by: "Ben Example" }], nameOnOrder: "Anna Example" }));
    for (const html of [wrong.card, wrong.pickup])
      expect(html).toMatch(/<p[^>]*text-destructive[^>]*>Name on the order: Anna Example\. Signed by Ben Example/);
  });
  it("no name on the order: said in red, on the card and in the pickup form", () => {
    const nameless = draw(read({ agreements: [{ ...byLink, signed_by: "Ben Example" }], nameOnOrder: null }));
    for (const html of [nameless.card, nameless.pickup])
      expect(html).toMatch(/<p[^>]*text-destructive[^>]*>No name on the order\. Signed by Ben Example/);
  });
  it("the same name in other capitals and spaces is no other name; on the shop's device staff saw who signed; an erased one isn't compared", () => {
    for (const one of [{ ...byLink, signed_by: " anna  BERG" }, { ...signed, signed_by: "Ben Example" }, { ...byLink, signed_by: "Ben Example", erased: true }]) {
      const { card, pickup } = draw(read({ agreements: [one] }));
      expect(card + pickup).not.toContain("Name on the order");
    }
  });
  it("Withdraw and erase: for owners and managers, for one signed by link", () => {
    expect(draw(read({ agreements: [byLink], mayErase: true })).card).toContain("Withdraw and erase");
    expect(draw(read({ agreements: [byLink] })).card).not.toContain("Withdraw and erase");
    expect(draw(read({ agreements: [signed], mayErase: true })).card).not.toContain("Withdraw and erase");
  });
  it("a withdrawn one doesn't count: not signed, said below by whom it was withdrawn, and nothing to open", () => {
    const gone: SignedAgreement = { ...byLink, signed_by: null, erased: true, withdrawn_at: "2026-12-25T04:00:00.000Z", withdrawn_by_name: "Olga" };
    const { card, pickup } = draw(read({ agreements: [gone], mayErase: true }));
    expect(card).toContain("Not signed yet");
    expect(card).toContain("Withdrawn 25 December 2026, 11:00 by Olga");
    expect(card).not.toMatch(/agreements\/a2|agreement\/a2|Withdraw and erase|null/);
    expect(pickup).toContain("No signed agreement");
    const before = { ...signed, id: "a1" };
    expect(draw(read({ agreements: [gone, before] })).pickup).toContain("Signed by Anna Berg");
  });
});
