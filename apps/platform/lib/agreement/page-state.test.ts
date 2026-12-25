/** The customer's page as a state: what empties what, what is missing, what an answer changes. */
import { describe, expect, it } from "vitest";
import { annaDetails, offerFixture, ORDER_ID, PAGE_KEY, signature } from "./fixtures";
import { needs, openPage, requestOf, step, type PageState, type Step } from "./page-state";

const after = (state: PageState, ...steps: Step[]) => steps.reduce(step, state);
const opened = () => openPage(offerFixture(), annaDetails);
const filled = () =>
  after(
    opened(),
    { do: "read", on: true },
    { do: "tick", index: 0, on: true },
    { do: "tick", index: 1, on: true },
    { do: "cover", answer: "no" },
    { do: "draw", strokes: signature },
  );
const emptied = { read: false, ticks: [false, false], cover: null, strokes: [] };

describe("filling in", () => {
  it("opens with what the shop knows, and nothing typed", () => {
    expect(opened()).toMatchObject({ details: annaDetails, language: "en", touched: false, ...emptied });
    expect(openPage(offerFixture(), { ...annaDetails, email: null, address: null }).details).toMatchObject({ email: "", address: "" });
  });
  it("anything typed, ticked, answered or drawn counts as something to lose", () => {
    const steps: Step[] = [
      { do: "type", field: "name", value: "Anna B" },
      { do: "read", on: true },
      { do: "tick", index: 0, on: true },
      { do: "cover", answer: "yes" },
      { do: "draw", strokes: signature },
    ];
    for (const one of steps) expect(after(opened(), one).touched, one.do).toBe(true);
  });
  it("a changed detail, tick or answer empties the signature, and only that", () => {
    for (const one of [
      { do: "type", field: "phone", value: "+4612345678" },
      { do: "read", on: false },
      { do: "tick", index: 1, on: false },
      { do: "cover", answer: "yes" },
    ] satisfies Step[]) {
      const next = after(filled(), one);
      expect(next.strokes, one.do).toEqual([]);
      expect(needs(next).some((n) => n.at === "signature"), one.do).toBe(true);
    }
    expect(after(filled(), { do: "cover", answer: "yes" })).toMatchObject({ read: true, ticks: [true, true], details: annaDetails });
  });
  it("the other language: details stay, everything else is empty", () => {
    const typed = after(filled(), { do: "type", field: "name", value: "Anna B" });
    const next = after(typed, { do: "draw", strokes: signature }, { do: "language", language: "th" });
    expect(next).toMatchObject({ language: "th", details: { ...annaDetails, name: "Anna B" }, ...emptied });
    expect(after(filled(), { do: "language", language: "en" })).toMatchObject({ strokes: signature });
  });
});

describe("what is missing, in the page's order", () => {
  it("everything", () => {
    const empty = openPage(offerFixture(), { name: null, nationality: null, phone: null, email: null, address: null });
    expect(needs(empty).map((n) => n.at)).toEqual(["read", "name", "nationality", "phone", "tick0", "tick1", "cover", "signature"]);
    expect(needs(filled())).toEqual([]);
  });
  it("no notice, no ticks, no question: nothing is asked of them", () => {
    const offer = offerFixture();
    offer.terms.texts = { en: { terms: "x", ticks: [], question: null, notice: null } };
    expect(needs(openPage(offer, annaDetails)).map((n) => n.at)).toEqual(["signature"]);
  });
  it("cover on the order: not asked, and none is sent", () => {
    const offer = offerFixture();
    offer.order.cover = true;
    const page = openPage(offer, annaDetails);
    expect(needs(page).some((n) => n.at === "cover")).toBe(false);
    expect(requestOf(page, ORDER_ID, PAGE_KEY).cover).toBeNull();
  });
  it("a letter that can't be printed is named", () => {
    const page = after(filled(), { do: "type", field: "name", value: "Жanna" });
    expect(needs(page)[0]).toEqual({ at: "name", why: "letters", letters: ["Ж"] });
  });
});

describe("what is sent", () => {
  it("exactly the keys the database takes, and no customer", () => {
    expect(requestOf(filled(), ORDER_ID, PAGE_KEY)).toEqual({
      order_id: ORDER_ID, key: PAGE_KEY, version: 3, language: "en", order_hash: "a".repeat(64),
      cover: "no", ticks: [true, true], details: annaDetails, strokes: signature,
    });
  });
});

describe("the answers", () => {
  const sent = () => after(filled(), { do: "send" });
  it("while it is sent nothing changes", () => {
    expect(after(sent(), { do: "type", field: "name", value: "x" }, { do: "cover", answer: "yes" }, { do: "language", language: "th" })).toEqual(sent());
  });
  it("signed out, not allowed, wrong address, a bad request, busy: nothing was signed, all stays, signature included", () => {
    for (const kind of ["signed_out", "not_allowed", "wrong_address", "bad", "try_again"] as const) {
      const next = after(sent(), { do: "answer", answer: { kind } });
      expect(next, kind).toMatchObject({ phase: "open", lost: false, said: kind, details: annaDetails, strokes: signature, cover: "no" });
    }
  });
  it("no answer: not known, closed for typing, and stays not known until a sure answer", () => {
    const lost = after(sent(), { do: "answer", answer: { kind: "unknown" } });
    expect(lost).toMatchObject({ phase: "closed", lost: true, said: "unknown", strokes: signature });
    expect(after(lost, { do: "type", field: "name", value: "x" })).toEqual(lost);
    for (const kind of ["signed_out", "not_allowed", "wrong_address", "bad", "try_again", "unknown"] as const)
      expect(after(lost, { do: "send" }, { do: "answer", answer: { kind } }), kind).toMatchObject({
        phase: "closed", lost: true, said: kind, strokes: signature,
      });
  });
  it("signed: everything typed is dropped", () => {
    const done = after(sent(), { do: "answer", answer: { kind: "signed", id: ORDER_ID, toCheck: true } });
    expect(done).toMatchObject({ phase: "done", end: { kind: "signed", id: ORDER_ID, toCheck: true }, touched: false, strokes: [] });
    expect(JSON.stringify(done)).not.toContain("Anna");
  });
  it("the booking changed, or this page signed something else: over, everything dropped", () => {
    for (const kind of ["order_changed", "hold_expired", "key_used"] as const) {
      const over = after(sent(), { do: "answer", answer: { kind } });
      expect(over).toMatchObject({ phase: "done", end: { kind }, touched: false });
      expect(JSON.stringify(over)).not.toContain("Anna");
    }
  });
  it("new terms: shown, details stay, the rest is empty even if no word changed", () => {
    const newer = offerFixture();
    newer.terms.version = 4;
    const next = after(sent(), { do: "answer", answer: { kind: "terms_changed", offer: newer } });
    expect(next).toMatchObject({ phase: "open", lost: false, said: "terms_changed", details: annaDetails, touched: true, ...emptied });
    expect(next.offer.terms.version).toBe(4);
    expect(requestOf(next, ORDER_ID, PAGE_KEY).version).toBe(4);
  });
  it("new terms in one language only: the page follows", () => {
    const newer = offerFixture();
    newer.terms = { ...newer.terms, version: 4, language: "th", texts: { th: newer.terms.texts.th } };
    expect(after(sent(), { do: "answer", answer: { kind: "terms_changed", offer: newer } }).language).toBe("th");
  });
  it("a field the server refuses is marked, until it is changed", () => {
    const next = after(sent(), { do: "answer", answer: { kind: "invalid", at: "name", why: "letters", letters: ["Ж"] } });
    expect(next).toMatchObject({ phase: "open", lost: false, marked: [{ at: "name", why: "letters", letters: ["Ж"] }] });
    expect(after(next, { do: "type", field: "name", value: "Zanna" }).marked).toEqual([]);
  });
  it("Sign with something missing marks it, and sends nothing", () => {
    const next = after(opened(), { do: "check" });
    expect(next.marked.map((n) => n.at)).toEqual(["read", "tick0", "tick1", "cover", "signature"]);
    expect(next.phase).toBe("open");
  });
});
