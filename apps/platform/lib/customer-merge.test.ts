import { describe, expect, it } from "vitest";
import { afterLostAnswer, mergeDetails, mergePlan, mergeReasons, tellApart, type MergeDetail, type MergeSide } from "./customer-merge";

const none = Object.fromEntries(mergeDetails.map((f) => [f, null])) as Record<MergeDetail, string | null>;
const side = (id: string, details: Partial<Record<MergeDetail, string | null>> = {}, more: Partial<MergeSide> = {}): MergeSide => ({
  id,
  updatedAt: "2026-12-22T03:00:00.123456+00:00",
  details: { ...none, full_name: "Ann Demo", ...details },
  shown: { ...none, full_name: "Ann Demo", ...details },
  archived: false,
  doNotRent: false,
  reason: null,
  hasNotes: false,
  hasTags: false,
  hasAccount: false,
  orders: 0,
  ...more,
});
const A = "a1";
const B = "b1";

describe("what is lost", () => {
  it("every one of the seven details that both have and that differ, with the merged customer's value, in the database's order", () => {
    const all = (n: string) => Object.fromEntries(mergeDetails.map((f) => [f, `${f} ${n}`])) as Record<MergeDetail, string>;
    expect(mergePlan(side(A, all("1")), side(B, all("2"))).lost).toEqual(
      mergeDetails.map((field) => ({ field, value: `${field} 2` })),
    );
    expect(mergeDetails).toEqual([
      "full_name", "phone", "email", "line_id", "nationality", "language", "local_address",
    ]);
  });

  it("the other way round loses the other one's", () => {
    const john = side(A, { full_name: "John Smith", phone: "+66811" });
    const jon = side(B, { full_name: "Jon Smith", phone: "+66822" });
    expect(mergePlan(john, jon).lost).toEqual([
      { field: "full_name", value: "Jon Smith" },
      { field: "phone", value: "+66822" },
    ]);
    expect(mergePlan(jon, john).lost).toEqual([
      { field: "full_name", value: "John Smith" },
      { field: "phone", value: "+66811" },
    ]);
  });

  it("the same, one empty, or an email that differs only in capitals: not lost; a name in capitals is", () => {
    expect(
      mergePlan(side(A, { email: "Ann@Demo.test", phone: null }), side(B, { email: "ann@demo.TEST", phone: "+66822" })).lost,
    ).toEqual([]);
    expect(mergePlan(side(A), side(B, { full_name: "ANN DEMO" })).lost).toEqual([{ field: "full_name", value: "ANN DEMO" }]);
  });

  it("compared as stored, shown by its name", () => {
    const keep = side(A, { nationality: "TH" });
    const merge = side(B, { nationality: "DE" });
    merge.shown.nationality = "Germany";
    expect(mergePlan(keep, merge).lost).toEqual([{ field: "nationality", value: "Germany" }]);
  });

  it("a detail the database named is shown too, once, in its place", () => {
    const keep = side(A, { phone: "1", email: "i@demo.test", line_id: "x" });
    const merge = side(B, { phone: "2", email: "I@demo.test", line_id: "y" });
    expect(mergePlan(keep, merge, ["email", "phone"]).lost.map((l) => l.field)).toEqual(["phone", "email", "line_id"]);
  });
});

describe("the rest that is said", () => {
  it("nothing to say: two empty customers", () => {
    expect(mergePlan(side(A), side(B))).toEqual({
      orders: 0, lost: [], filled: [], notes: false, tags: false, comesBack: false, account: false, doNotRent: null,
      askNumber: false, photos: 0,
    });
  });

  it("the orders that move are the merged one's, whichever way", () => {
    const one = side(A, {}, { orders: 1 });
    const four = side(B, {}, { orders: 4 });
    expect(mergePlan(one, four).orders).toBe(4);
    expect(mergePlan(four, one).orders).toBe(1);
  });

  it("an empty detail is filled; notes and tags are joined when the merged one has any", () => {
    const keep = side(A, { phone: "1" });
    const merge = side(B, { phone: "1", email: "a@b.c", language: "th" }, { hasNotes: true, hasTags: true });
    expect(mergePlan(keep, merge)).toMatchObject({ filled: ["email", "language"], notes: true, tags: true });
    expect(mergePlan(merge, keep)).toMatchObject({ filled: [], notes: false, tags: false });
  });

  it("one archived: the kept one is active, whichever stays; both archived: it stays archived", () => {
    const active = side(A);
    const archived = side(B, {}, { archived: true });
    expect(mergePlan(active, archived).comesBack).toBe(true);
    expect(mergePlan(archived, active).comesBack).toBe(true);
    expect(mergePlan(archived, side(A, {}, { archived: true })).comesBack).toBe(false);
  });

  it("Do not rent: either one's reason, both joined, the same said once", () => {
    const bad = (id: string, reason: string) => side(id, {}, { doNotRent: true, reason });
    expect(mergePlan(side(A), bad(B, "Unpaid"))).toMatchObject({ doNotRent: "Unpaid" });
    expect(mergePlan(bad(B, "Unpaid"), side(A))).toMatchObject({ doNotRent: "Unpaid" });
    expect(mergePlan(bad(A, "Unpaid"), bad(B, "Crash"))).toMatchObject({ doNotRent: "Unpaid / Crash" });
    expect(mergePlan(bad(A, "Unpaid"), bad(B, "Unpaid"))).toMatchObject({ doNotRent: "Unpaid" });
  });
});

describe("the Moto Mangos account", () => {
  it("moves when only the merged one has it; not when the kept one, both or neither has", () => {
    const has = (id: string, hasAccount: boolean) => side(id, {}, { hasAccount });
    expect(mergePlan(has(A, false), has(B, true)).account).toBe(true);
    for (const [keep, merge] of [[true, false], [true, true], [false, false]])
      expect(mergePlan(has(A, keep), has(B, merge)).account, `${keep} ${merge}`).toBe(false);
  });
});

describe("two with the same name are told apart", () => {
  it("different names: nothing is added", () => {
    expect(tellApart(side(A), side(B, { full_name: "Anne Demo" }))).toBeNull();
  });

  it("by the phone, or the email, or the number of orders, whichever differs first; else by their place", () => {
    const at = (phone: string | null, email: string | null, orders: number) => ({ details: { phone, email }, orders });
    const two = (x: ReturnType<typeof at>, y: ReturnType<typeof at>) =>
      tellApart(side(A, x.details, { orders: x.orders }), side(B, y.details, { orders: y.orders }));
    expect(two(at("1", "a@b.c", 1), at("2", "d@e.f", 2))).toBe("phone");
    expect(two(at("1", "a@b.c", 1), at(null, "a@b.c", 1))).toBe("phone");
    expect(two(at("1", "a@b.c", 1), at("1", "d@e.f", 2))).toBe("email");
    expect(two(at(null, "a@b.c", 1), at(null, "A@B.C", 2))).toBe("orders");
    expect(two(at("1", "a@b.c", 1), at("1", "a@b.c", 1))).toBe("place");
  });

  it("a name in other capitals or with other spaces is read as the same name", () => {
    expect(tellApart(side(A, { phone: "1" }), side(B, { full_name: "ANN  Demo", phone: "2" }))).toBe("phone");
  });
});

describe("after a lost answer", () => {
  it("only what the database says after reading both is definite; everything else may still have been merged", () => {
    const definite = ["merged", "merged_here", "not_found", "anonymised", "stale", "two_accounts",
      "notes_too_long", "reason_too_long", "too_many_tags", "details_lost"];
    for (const reason of mergeReasons) {
      const answer = { ok: false as const, reason };
      expect(afterLostAnswer(answer, false), reason).toEqual(answer);
      expect(!!afterLostAnswer(answer, true).unsure, reason).toBe(!definite.includes(reason));
    }
  });
});
