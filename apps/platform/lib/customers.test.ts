import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addTag,
  appendRows,
  changedFields,
  customerProblems,
  customerReasons,
  emptyCustomer,
  listFilters,
  reasonOfError,
  savedElsewhere,
  shownValues,
  valuesOf,
  type CustomerValues,
  detailsToAdd,
  emptyDetails,
  sameContact,
} from "./customers";
import en from "../messages/en.json";
import th from "../messages/th.json";

const saved: CustomerValues = {
  ...emptyCustomer,
  full_name: "Somchai Demo",
  phone: "+66812345678",
  notes: "Likes scooters",
  tags: ["regular"],
};

describe("the list's filters (customer_list)", () => {
  it("nothing chosen: the customers who are not archived, 50 a page", () => {
    expect(listFilters({ q: "", show: "all", tag: "" }, null)).toEqual({
      archived: "no",
      page_size: 50,
    });
  });

  it("Do not rent finds archived customers too; Archived only those", () => {
    expect(listFilters({ q: "", show: "do_not_rent", tag: "" }, null)).toMatchObject({
      do_not_rent: true,
      archived: "all",
    });
    expect(listFilters({ q: "", show: "archived", tag: "" }, null)).toMatchObject({ archived: "yes" });
  });

  it("sends the search and the tag as typed, trimmed, and the cursor exactly as it came", () => {
    const after = { name_key: "ñandú  x", id: "00000000-0000-4000-8000-000000000001" };
    expect(listFilters({ q: " 50% ", show: "all", tag: " VIP " }, after)).toEqual({
      q: "50%",
      tag: "VIP",
      archived: "no",
      after,
      page_size: 50,
    });
  });
});

it("a row moved by a rename between two pages is shown once", () => {
  expect(appendRows([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }])).toEqual([
    { id: "a" },
    { id: "b" },
    { id: "c" },
  ]);
});

describe("the form", () => {
  it("sends only what changed, and an emptied field as empty", () => {
    expect(changedFields(saved, {})).toEqual({});
    expect(changedFields(saved, { full_name: "Somchai Demo" })).toEqual({});
    expect(changedFields(saved, { phone: "", tags: ["regular", "vip"] })).toEqual({
      phone: "",
      tags: ["regular", "vip"],
    });
    expect(changedFields(saved, { tags: ["regular"] })).toEqual({});
  });

  it("after a reload keeps what was typed, takes the rest from the new copy, and sends no one else's change back", () => {
    const edits = { notes: "Pays cash" };
    const latest = { ...saved, phone: "+66899999999", notes: "Tall" };
    expect(shownValues(latest, edits)).toMatchObject({ phone: "+66899999999", notes: "Pays cash" });
    expect(changedFields(latest, edits)).toEqual({ notes: "Pays cash" });
    // The field both changed is named, with what the other person saved.
    expect(savedElsewhere(saved, latest, edits)).toEqual({ notes: "Tall" });
  });

  it("an empty field of the read is an empty text", () => {
    expect(
      valuesOf({
        full_name: "A",
        phone: null,
        email: null,
        line_id: null,
        nationality: null,
        language: null,
        local_address: null,
        notes: null,
        tags: [],
      }),
    ).toEqual({ ...emptyCustomer, full_name: "A" });
  });

  it("says which field can't be saved, by save_customer()'s own limits", () => {
    expect(customerProblems({ ...saved })).toEqual({});
    expect(customerProblems({ ...saved, full_name: "  " })).toEqual({ full_name: "nameNeeded" });
    expect(
      customerProblems({
        ...saved,
        full_name: "x".repeat(201),
        email: "no at sign",
        line_id: "x".repeat(101),
        local_address: "x".repeat(501),
        notes: "x".repeat(4001),
      }),
    ).toEqual({
      full_name: "tooLong",
      email: "emailInvalid",
      line_id: "tooLong",
      local_address: "tooLong",
      notes: "tooLong",
    });
    // A phone save_customer() reads as international may be typed longer than 40.
    expect(customerProblems({ ...saved, phone: "x".repeat(41) })).toEqual({ phone: "tooLong" });
    expect(customerProblems({ ...saved, phone: `+66 ${" ".repeat(40)}81 234 5678` })).toEqual({});
    // Postgres counts characters: 4,000 emoji are 4,000.
    expect(customerProblems({ ...saved, notes: "🛵".repeat(4000) })).toEqual({});
  });

  it("tags: trimmed, once each, 40 characters, 20 at most", () => {
    expect(addTag(["a"], "  b ")).toEqual({ tags: ["a", "b"] });
    expect(addTag(["a"], "a")).toEqual({ tags: ["a"] });
    expect(addTag(["a"], "  ")).toEqual({ tags: ["a"] });
    expect(addTag([], "x".repeat(41))).toEqual({ problem: "tagTooLong" });
    const twenty = Array.from({ length: 20 }, (_, i) => `t${i}`);
    expect(addTag(twenty, "one more")).toEqual({ problem: "tooManyTags" });
    expect(addTag(twenty, "t3")).toEqual({ tags: twenty });
  });
});

describe("a database error as a reason", () => {
  afterEach(() => vi.restoreAllMocks());

  it("goes by the error's code", () => {
    const of = (code: string, message = "") => reasonOfError({ code, message }, "save_customer");
    for (const code of ["55P03", "57014", "40P01"]) expect(of(code), code).toBe("try_again");
    expect(of("42501", "role_not_allowed")).toBe("not_allowed");
    expect(of("22023", "invalid_customer")).toBe("invalid");
    expect(of("P0001", "customer_not_found")).toBe("not_found");
    expect(of("P0001", "customer_merged")).toBe("merged");
    expect(of("P0001", "customer_anonymised")).toBe("anonymised");
  });

  it("before PR 1's migration (no such function, no such column): not available yet", () => {
    for (const code of ["PGRST202", "42883", "42703"])
      expect(reasonOfError({ code, message: "x" }, "customer_list"), code).toBe("not_available");
  });

  it("anything else is server_error, logged by its code and never with what a person typed", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      reasonOfError(
        { code: "23514", message: "bad row Somchai", details: "Failing row (Somchai, +66812345678)" } as never,
        "save_customer",
      ),
    ).toBe("server_error");
    expect(log).toHaveBeenCalledWith("customer call failed", "save_customer", "23514");
  });
});

it("every reason has its words in English and Thai", () => {
  for (const reason of customerReasons) {
    expect(en.Customers.refusal, reason).toHaveProperty(reason);
    expect(th.Customers.refusal, reason).toHaveProperty(reason);
  }
});

it("the Customers words have the same keys in English and Thai, none empty", () => {
  const keys = (o: object, at = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) => {
      if (typeof v === "string") {
        expect(v.trim(), at + k).not.toBe("");
        return [at + k];
      }
      return keys(v as object, `${at}${k}.`);
    });
  expect(keys(th.Customers)).toEqual(keys(en.Customers));
});

describe("details for a customer there already is", () => {
  it("a field is empty when there is nothing in it but spaces; the name never counts", () => {
    expect(
      emptyDetails({
        full_name: "", phone: "+66812345678", email: null, line_id: " ", nationality: "TH",
        language: "", local_address: null, notes: "x", tags: [],
      }),
    ).toEqual(["email", "line_id", "language", "local_address", "tags"]);
  });

  it("only what was typed and is empty there: a value there is never replaced, an empty one never sent", () => {
    expect(
      detailsToAdd(
        { full_name: "B", phone: "1234567", email: " a@b.c ", line_id: " ", notes: " two\nlines ", tags: [] },
        ["email", "line_id", "notes", "tags"],
      ),
    ).toEqual({ email: "a@b.c", notes: " two\nlines " });
    expect(detailsToAdd({ tags: ["vip"] }, ["tags"])).toEqual({ tags: ["vip"] });
    expect(detailsToAdd({ tags: ["vip"] }, [])).toEqual({});
    expect(detailsToAdd({ full_name: "B" }, ["full_name" as never])).toEqual({});
  });

  it("a phone or an email is a match to act on; a name alone is a hint", () => {
    expect(sameContact({ matches: ["phone"] })).toBe(true);
    expect(sameContact({ matches: ["name", "email"] })).toBe(true);
    expect(sameContact({ matches: ["name"] })).toBe(false);
  });
});
