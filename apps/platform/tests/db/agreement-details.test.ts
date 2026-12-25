/**
 * The typed details of a signed agreement (migration 20270101003700,
 * agreement_details()): one list of values through save_customer() and
 * through ours, every sign that is refused by itself, the comparison with
 * the customer's record, and the strokes. A pure function, asked directly
 * as the database's owner; agreement-sign.test.ts sends the same through
 * the door.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { person, rowOf, THAILAND } from "./customer-merge";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { DETAILS, RECORD, rpc, STROKES } from "./signed-agreements";

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("agreement-details", THAILAND);
}, 120_000);
afterAll(async () => deleteTenant(shop));

type Read = { details?: Record<string, string | null>; field?: string; why?: string };
/** JSON in ASCII alone, so that no shell or terminal changes a letter on the way. */
const ascii = (value: unknown) =>
  `'${JSON.stringify(value)
    .replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replaceAll("'", "''")}'::jsonb`;
const readAll = (list: unknown[]): Read[] =>
  JSON.parse(
    sqlValue(`select jsonb_agg(platform_private.agreement_details(e.value) order by e.n)
      from jsonb_array_elements(${ascii(list)}) with ordinality e(value, n);`),
  );
const read = (details: unknown) => readAll([details])[0];
const withField = (field: string, value: unknown) => ({ ...DETAILS, [field]: value });

describe("what is stored", () => {
  it("all five as typed; empty or left out email and address are null", () => {
    expect(read(DETAILS)).toEqual({ details: DETAILS });
    const { name, nationality, phone } = DETAILS;
    const bare = { details: { name, nationality, phone, email: null, address: null } };
    expect(readAll([
      { name, nationality, phone },
      { name, nationality, phone, email: "", address: "   " },
      { name, nationality, phone, email: null, address: null },
    ])).toEqual([bare, bare, bare]);
  });

  it("name, nationality and phone must be there", () => {
    for (const field of ["name", "nationality", "phone"])
      expect(readAll(["", "  ", null].map((v) => withField(field, v))), field)
        .toEqual(Array(3).fill({ field, why: "missing" }));
  });

  it("200 letters of a name pass and 201 don't; so do 40, 320 and 500 of the others", () => {
    const mail = (n: number) => `${"a".repeat(n - 7)}@ex.org`;
    const cases: [string, (n: number) => string, number][] = [
      ["name", (n) => "a".repeat(n), 200],
      ["phone", (n) => "x".repeat(n), 40],
      ["email", mail, 320],
      ["address", (n) => "a".repeat(n), 500],
    ];
    for (const [field, make, most] of cases) {
      expect(read(withField(field, make(most))).details?.[field], field).toBe(make(most));
      expect(read(withField(field, make(most + 1))), field).toEqual({ field, why: "too_long" });
    }
  });

  it("another shape raises invalid_request, and the error repeats nothing", () => {
    for (const wrong of [
      "MARKED", [], null, 5, { ...DETAILS, customer_id: "MARKED" },
      withField("name", { MARKED: 1 }), withField("phone", 812345678), withField("email", true),
    ]) {
      const { failed } = sql(`select platform_private.agreement_details(${ascii(wrong)});`);
      expect(failed, JSON.stringify(wrong)).toContain("invalid_request");
      expect(failed).not.toContain("MARKED\"");
    }
  });
});

describe("as save_customer() stores them", () => {
  const PHONES = [
    "+66 81 234 5678", "0066 81 234 5678", "+66 (0)81-234.5678", "0066 (0) 81 234 5678", "081-234 5678",
    "(081) 234 5678", "+1 (555) 010-0199", "+0123456789", "00", "+66", "ext. 12", "x".repeat(40), "x".repeat(41),
    "+66 81 234 5678 ext 9", "  0812345678  ", "+123456789012345", "+1234567890123456", "+66\u00a081\u00a0234\u00a05678",
  ];
  const cases: [string, string, unknown[]][] = [
    ["name", "full_name", ["Anna Berg", "  Anna  ", "Åsa Ö", "a".repeat(200), "a".repeat(201), "สมชาย ใจดี", "Nguyễn Văn A"]],
    ["nationality", "nationality", ["SE", "se", " th ", "S", "SWE", "S1", "ÅL"]],
    ["phone", "phone", PHONES],
    ["email", "email", ["a@b.co", " A@B.Co ", "a@b", "a b@c.de", "a@b@c.de", "@b.de", "a@b.", "a\u00a0b@c.de",
      `${"a".repeat(313)}@ex.org`, `${"a".repeat(314)}@ex.org`, ""]],
    ["address", "local_address", ["Room 12", " Room 12 ", "Room 12\nBeach Road", "a".repeat(500), "a".repeat(501), ""]],
  ];
  for (const [field, column, values] of cases)
    it(`${field}: ${values.length} values, the same result`, async () => {
      for (const value of values) {
        const saved = await rpc<{ ok?: boolean; id: string }>(shop.members.staff.db, "save_customer", {
          p_tenant_id: shop.id,
          p_customer: { full_name: "Someone", [column]: value },
        });
        const theirs = "code" in saved ? "refused" : ((await rowOf(saved.id))[column] as string | null);
        const got = read(withField(field, value));
        const ours = got.field ? "refused" : got.details![field];
        // An empty phone is no phone to save_customer(); a signature needs one.
        expect(ours, `${field} ${JSON.stringify(value).slice(0, 60)}`).toBe(theirs);
      }
    });
});

describe("signs that are refused, each by itself", () => {
  const range = (from: number, to = from) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const UNSEEN = [
    ...range(0x01, 0x08), 0x0b, 0x0c, ...range(0x0e, 0x1f), ...range(0x7f, 0x9f),
    0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, ...range(0x180b, 0x180f), ...range(0x200b, 0x200f),
    ...range(0x2028, 0x202e), ...range(0x2060, 0x206f), 0x3164, ...range(0xfe00, 0xfe0f), 0xfeff, 0xffa0,
    ...range(0xfff0, 0xfff8), ...range(0x1bca0, 0x1bca3), ...range(0x1d173, 0x1d17a),
    0xe0000, 0xe0001, 0xe0020, 0xe007f, 0xe0100, 0xe01ef, 0xe0fff,
  ];
  const TURNS = [0x200e, 0x200f, 0x061c, ...range(0x202a, 0x202e), ...range(0x2066, 0x2069)];

  it("the list holds every sign that turns the direction", () => {
    for (const code of TURNS) expect(UNSEEN).toContain(code);
  });
  for (const field of ["name", "nationality", "phone", "email", "address"])
    it(`${field}: ${UNSEEN.length} invisible and direction-turning signs`, () => {
      const base = DETAILS[field as keyof typeof DETAILS];
      const got = readAll(UNSEEN.map((c) => withField(field, `${base.slice(0, 1)}${String.fromCodePoint(c)}${base.slice(1)}`)));
      const passed = UNSEEN.filter((_, i) => got[i].field !== field || got[i].why !== "letters");
      expect(passed.map((c) => c.toString(16))).toEqual([]);
    });
  it("one at the very start or end isn't trimmed away in silence", () => {
    for (const c of ["\u200b", "\u202e", "\ufeff", "\u2028"])
      expect(readAll([withField("name", `${c}Anna`), withField("name", `Anna${c}`)]))
        .toEqual(Array(2).fill({ field: "name", why: "letters" }));
  });
  it("a tab or a line break: refused in four fields, taken in the address", () => {
    for (const c of ["\t", "\n", "\r", "\r\n"]) {
      for (const field of ["name", "nationality", "phone", "email"])
        expect(read(withField(field, `${DETAILS[field as "name"]}${c}`)), field).toEqual({ field, why: "letters" });
      expect(read(withField("address", `Room 1${c}Beach`)).details?.address).toBe(`Room 1${c}Beach`);
    }
  });
  it("Cyrillic, Chinese and an emoji can't be printed, in any field", () => {
    for (const word of ["Анна", "安娜", "😀"])
      for (const field of ["name", "phone", "address"])
        expect(read(withField(field, word)), `${field} ${word}`).toEqual({ field, why: "letters" });
    for (const word of ["Анна", "安娜", "😀"])
      expect(read(withField("email", `${word}@example.test`))).toEqual({ field: "email", why: "letters" });
    expect(readAll(["Анна", "安", "😀"].map((v) => withField("nationality", v))).map((r) => r.field))
      .toEqual(Array(3).fill("nationality"));
  });
  it("U+2011, the hyphen of pasted phone numbers, is refused here: our server turns it first", () => {
    expect(read(withField("phone", "081\u2011234\u20115678"))).toEqual({ field: "phone", why: "letters" });
  });
  it("Thai and Vietnamese pass", () => {
    for (const name of ["สมชาย ใจดี", "Nguyễn Thị Ánh"]) expect(read(withField("name", name)).details?.name).toBe(name);
  });
});

describe("what differs from the record", () => {
  const differs = (details: Record<string, unknown>, customer: string) =>
    sqlValue(`select array_to_string(platform_private.agreement_details_differ(
        platform_private.agreement_details(${ascii(details)}) -> 'details', c), ',')
      from platform.customers c where c.id = '${customer}';`);

  it("nothing; capitals of an email and the kind of line end don't count", async () => {
    const same = await person(shop, RECORD);
    expect(differs(DETAILS, same)).toBe("");
    expect(differs({ ...DETAILS, email: "ANNA@example.test", address: "Beach Hotel\r\nRoom 12" }, same)).toBe("");
  });
  it("each by its name, and all five at a record that holds only a name", async () => {
    const same = await person(shop, RECORD);
    const others = { name: "Anna Bergh", nationality: "NO", phone: "+66812345679", email: null, address: "Room 13" };
    for (const [field, value] of Object.entries(others))
      expect(differs(withField(field, value), same), field).toBe(field);
    expect(differs(DETAILS, await person(shop, { full_name: "Anna" }))).toBe("name,nationality,phone,email,address");
  });
  it("a phone: 081-234 5678 is +66812345678, both ways round; another number isn't", async () => {
    const at = (phone: string) => person(shop, { ...RECORD, phone });
    const cases: [string, string, boolean][] = [
      ["081-234 5678", "+66812345678", true],
      ["+66 81 234 5678", "081 234 5678", true],
      ["(081) 234.5678", "0812345678", true],
      ["081-234 5679", "+66812345678", false],
      ["0812345678", "+668123456789", false],
      ["812345678", "+66812345678", false],
      ["+46812345678", "+66812345678", false],
      ["0701234567", "+46701234567", true],
      ["ext 12", "ext 13", false],
    ];
    for (const [typed, known, same] of cases)
      expect(differs(withField("phone", typed), await at(known)), `${typed} ${known}`).toBe(same ? "" : "phone");
  });
});

describe("the strokes", () => {
  const problem = (strokes: unknown) =>
    sqlValue(`select coalesce(platform_private.agreement_strokes_problem(${ascii(strokes)}), 'fine');`);

  it("a signature passes; none, or one too small, doesn't", () => {
    expect(problem(STROKES)).toBe("fine");
    expect([null, []].map(problem)).toEqual(["missing", "missing"]);
    expect(problem([[1, 1, 100, 100]])).toBe("too_small");
    expect(problem([[1, 1, 10, 10, 20, 20, 29, 29, 5, 5]])).toBe("too_small");
    expect(problem([[1, 1, 10, 10, 20, 20, 31, 5, 5, 5]])).toBe("fine");
  });
  it("another shape: form", () => {
    for (const wrong of [
      "MARKED", {}, 5, [5], [[]], [[1, 2, 3]], [["1", "2"]], [[1.5, 2]], [[-1, 2]], [[1, 10_000]], [[null, 1]],
      [[1, 2], "x"], [[[1, 2]]], [[1e30, 1]],
    ]) expect(problem(wrong), JSON.stringify(wrong)).toBe("form");
  });
  it("200 strokes and 10,000 points pass; one more of either doesn't. The largest that pass stay under 100 KB", () => {
    const stroke = [1, 1, 50, 50, 9, 9];
    expect(problem(Array(200).fill(stroke))).toBe("fine");
    expect(problem(Array(201).fill(stroke))).toBe("too_large");
    const largest = Array.from({ length: 200 }, () => Array(100).fill(9_999) as number[]);
    largest[0][0] = 0;
    expect(problem(largest)).toBe("fine");
    expect(JSON.stringify(largest).length).toBeLessThanOrEqual(100 * 1024);
    expect(problem([...largest.slice(1), [...largest[0], 1, 1]])).toBe("too_large");
  });
});
