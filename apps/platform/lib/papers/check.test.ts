/**
 * What a paper may hold (content.ts), field by field and figure by figure:
 * parsePaper() refuses the rest and names the field, never what is in it.
 */
import { vatFor } from "@mango/core/quote";
import { describe, expect, it } from "vitest";
import { parsePaper, PaperContentError } from "./check";
import { limits, type Paper, type PaperLine, type RateGroup } from "./content";
import { drawPaper } from "./draw";
import { sample, samples } from "./samples";
import { templates, type TemplateVersion } from "./templates/index";

const change = (name: string, edit: (paper: Paper) => void) => {
  const paper = structuredClone(sample(name).paper);
  edit(paper);
  return paper;
};
const problems = (value: unknown): string[] => {
  try {
    parsePaper(value);
    return [];
  } catch (error) {
    if (!(error instanceof PaperContentError)) throw error;
    return error.problems;
  }
};
const TAX = "01-tax-invoice-company";

describe("the payment's stored rate_groups, unchanged", () => {
  // As platform_private.payment_vat() answers, whole numbers as text: copied
  // from what tests/db/payments.test.ts reads out of the database.
  const stored = {
    "one rate": [{ rate_bp: 700, net: "140187", vat: "9813", gross: "150000" }],
    "two rates": [
      { rate_bp: 800, net: "1000000", vat: "80000", gross: "1080000" },
      { rate_bp: 1000, net: "1000000", vat: "100000", gross: "1100000" },
    ],
    "no VAT": [{ rate_bp: null, net: "5000", vat: "0", gross: "5000" }],
  };
  it.each(Object.entries(stored))(
    "%s: read as numbers, and drawn",
    async (what, groups) => {
      const total = groups.reduce((sum, g) => sum + Number(g.gross), 0);
      const paper = change(
        what === "no VAT" ? "06-receipt-from-deposit" : TAX,
        (p) => {
          p.total = total;
          p.content.lines[0]!.amount = total;
          p.content.lines[0]!.rates = groups.map((g) => g.rate_bp);
          p.content.rate_groups = groups as unknown as RateGroup[];
        },
      );
      expect(parsePaper(paper).content.rate_groups).toEqual(
        groups.map((g) => ({
          rate_bp: g.rate_bp,
          gross: Number(g.gross),
          net: Number(g.net),
          vat: Number(g.vat),
        })),
      );
      expect(
        (await drawPaper(paper, { test: true, copy: false })).byteLength,
      ).toBeGreaterThan(1000);
    },
  );
  it.each([
    "1500.00",
    "150,000",
    "-150000",
    "0150000",
    " 150000",
    "",
    "1e5",
    "9007199254740993",
  ])("%j is no whole number of satang", (gross) => {
    const found = problems(
      change(TAX, (p) => {
        (p.content.rate_groups[0] as Record<string, unknown>).gross = gross;
      }),
    );
    expect(found.join()).toContain("content.rate_groups.0.gross");
  });
  it("a pin: a payment with a group below nothing (a credit set against one rate) has no paper", () => {
    // Recorded in tests/db/payments.test.ts too.
    const found = problems(
      change(TAX, (p) => {
        p.content.rate_groups = [
          { rate_bp: 700, net: "98", vat: "7", gross: "105" },
          { rate_bp: 10000, net: "-52", vat: "-53", gross: "-105" },
        ] as unknown as RateGroup[];
      }),
    );
    expect(found.join()).toContain("content.rate_groups.1.gross");
  });
});

describe("the VAT is the rate's", () => {
  it.each([
    ["a satang too much", 140186, 9814],
    ["a satang too little", 140188, 9812],
    ["none", 150000, 0],
    ["7% on top of the gross", 139500, 10500],
  ])("a tax invoice with %s is refused", (_, net, vat) => {
    const found = problems(
      change(TAX, (p) => {
        p.content.rate_groups = [{ rate_bp: 700, gross: 150000, net, vat }];
      }),
    );
    expect(found).toContain("content.rate_groups: not the VAT of the rate");
  });
  it("a credit note's too", () => {
    const paper = change("07-credit-note", (p) => {
      p.content.rate_groups = [
        { rate_bp: 700, gross: 50000, net: 46728, vat: 3272 },
      ];
      p.content.corrects!.figures = {
        original: 140187,
        right: 93459,
        difference: 46728,
      };
    });
    expect(problems(paper)).toEqual([
      "content.rate_groups: not the VAT of the rate",
    ]);
  });
  it("a rate stands once", () => {
    const paper = change(TAX, (p) => {
      p.content.rate_groups = [
        { rate_bp: 700, gross: 75000, net: 70093, vat: 4907 },
        { rate_bp: 700, gross: 75000, net: 70093, vat: 4907 },
      ];
    });
    expect(problems(paper)).toContain(
      "content.rate_groups: a rate stands there twice",
    );
  });

  /** An order's paper: each charge's own VAT, rounded, added up. */
  const bill = (charges: { gross: number; vat: number }[]) =>
    change("13-invoice", (p) => {
      const gross = charges.reduce((sum, c) => sum + c.gross, 0);
      const vat = charges.reduce((sum, c) => sum + c.vat, 0);
      const line = p.content.lines[0]!;
      p.content.lines = charges.map((c) => ({ ...line, amount: c.gross }));
      p.content.rate_groups = [{ rate_bp: 700, gross, net: gross - vat, vat }];
      p.content.bill = {
        order_total: gross,
        paid: 0,
        due: gross,
        credit: 0,
        due_on: null,
        papers: [],
        deposit: null,
      };
      p.total = gross;
    });
  it("an invoice may add up several roundings: a satang for each line, no more", () => {
    // 750.00 has 49.07 in it, twice is 98.14; 1,500.00 has 98.13.
    const twice = [
      { gross: 75000, vat: 4907 },
      { gross: 75000, vat: 4907 },
    ];
    expect(problems(bill(twice))).toEqual([]);
    expect(problems(bill([{ gross: 75000, vat: 4909 }, twice[1]!]))).toContain(
      "content.rate_groups: not the VAT of the rate",
    );
    expect(problems(bill([{ gross: 150000, vat: 9815 }]))).toContain(
      "content.rate_groups: not the VAT of the rate",
    );
  });
  it("holds for made-up orders of up to 60 charges, VAT inside and on top", () => {
    let state = 7;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
      const inside = round % 2 === 0;
      const charges = Array.from({ length: 1 + next(60) }, () => {
        const made = vatFor(BigInt(1 + next(90000)), 700, inside);
        return { gross: Number(made.gross), vat: Number(made.vat) };
      });
      expect(problems(bill(charges)), `round ${round}`).toEqual([]);
    }
  });
});

describe("the currency's own decimals", () => {
  it.each([
    ["THB", 0],
    ["THB", 3],
    ["JPY", 2],
    ["KWD", 2],
  ])("%s with %i is refused", (currency, exponent) => {
    expect(
      problems(
        change(TAX, (p) => {
          p.currency = currency;
          p.currency_exponent = exponent;
        }),
      ),
    ).toContain("currency_exponent: not the currency's");
  });
  it.each([
    ["THB", 2],
    ["JPY", 0],
    ["VND", 0],
    ["KWD", 3],
  ])("a pin: %s with %i is right", (currency, exponent) => {
    expect(
      problems(
        change(TAX, (p) => {
          p.currency = currency;
          p.currency_exponent = exponent;
        }),
      ),
    ).toEqual([]);
  });
});

describe("a line's rates are among the paper's", () => {
  const wrong = "content.lines: a rate that is not among content.rate_groups";
  it.each<[string, (line: PaperLine) => void]>([
    ["another rate", (l) => (l.rates = [1000])],
    ["no VAT, where all of it has VAT", (l) => (l.rates = [null])],
    ["one of two", (l) => (l.rates = [700, null])],
  ])("%s", (_, edit) => {
    expect(problems(change(TAX, (p) => edit(p.content.lines[0]!)))).toContain(
      wrong,
    );
  });
  it("a pin: a free line's rate has no group, because nothing was put into it", () => {
    const paper = change("14-order-summary-yen", (p) => {
      const line = p.content.lines[0]!;
      p.content.lines.push({ ...line, amount: 0, rates: [null] });
    });
    expect(problems(paper)).toEqual([]);
  });
});

describe("text that is nothing", () => {
  const nothing: [string, string][] = [
    ["a space", " "],
    ["an odd space", "\u00A0"],
    ["a zero-width space", "\u200B"],
    ["zero-width signs", "\u200C\uFEFF\u2060"],
    ["a line end", "\n"],
    ["a tone mark on nothing", "\u0E48"],
  ];
  const fields: [string, (p: Paper, v: string) => void][] = [
    ["content.buyer.name", (p, v) => (p.content.buyer.name = v)],
    ["content.buyer.address", (p, v) => (p.content.buyer.address = v)],
    ["content.seller.legal_name", (p, v) => (p.content.seller.legal_name = v)],
    ["content.seller.footer", (p, v) => (p.content.seller.footer = v)],
    ["content.lines.0.title", (p, v) => (p.content.lines[0]!.title = v)],
    ["number", (p, v) => (p.number = v)],
  ];
  it.each(
    nothing.flatMap(([what, value]) =>
      fields.map(([field, edit]) => [field, what, value, edit] as const),
    ),
  )("%s: %s is refused", (field, _, value, edit) => {
    expect(problems(change(TAX, (p) => edit(p, value)))).toEqual([
      `${field}: empty`,
    ]);
  });
});

describe("length limits", () => {
  const AGREEMENT = "12-agreement";
  const vehicle = (p: Paper) => p.content.agreement!.vehicles[0]!;
  const texts: [
    keyof typeof limits,
    string,
    string,
    (p: Paper, v: string) => void,
  ][] = [
    ["number", TAX, "number", (p, v) => (p.number = v)],
    ["number", TAX, "replaces", (p, v) => (p.replaces = v)],
    [
      "name",
      TAX,
      "content.seller.legal_name",
      (p, v) => (p.content.seller.legal_name = v),
    ],
    [
      "name",
      TAX,
      "content.seller.trade_name",
      (p, v) => (p.content.seller.trade_name = v),
    ],
    [
      "address",
      TAX,
      "content.seller.address",
      (p, v) => (p.content.seller.address = v),
    ],
    [
      "code",
      TAX,
      "content.seller.tax_id",
      (p, v) => (p.content.seller.tax_id = v),
    ],
    [
      "contact",
      TAX,
      "content.seller.phone",
      (p, v) => (p.content.seller.phone = v),
    ],
    [
      "contact",
      TAX,
      "content.seller.email",
      (p, v) => (p.content.seller.email = v),
    ],
    ["name", TAX, "content.buyer.name", (p, v) => (p.content.buyer.name = v)],
    [
      "address",
      TAX,
      "content.buyer.address",
      (p, v) => (p.content.buyer.address = v),
    ],
    [
      "code",
      TAX,
      "content.buyer.tax_id",
      (p, v) => (p.content.buyer.tax_id = v),
    ],
    [
      "code",
      TAX,
      "content.buyer.branch.number",
      (p, v) => (p.content.buyer.branch = { type: "branch", number: v }),
    ],
    [
      "name",
      AGREEMENT,
      "content.buyer.nationality",
      (p, v) => (p.content.buyer.nationality = v),
    ],
    [
      "encrypted",
      AGREEMENT,
      "content.buyer.passport_encrypted",
      (p, v) => (p.content.buyer.passport_encrypted = v),
    ],
    ["name", TAX, "content.order.place", (p, v) => (p.content.order.place = v)],
    [
      "title",
      TAX,
      "content.lines.0.title",
      (p, v) => (p.content.lines[0]!.title = v),
    ],
    [
      "code",
      TAX,
      "content.lines.0.plate",
      (p, v) => (p.content.lines[0]!.plate = v),
    ],
    [
      "note",
      "07-credit-note",
      "content.reason_typed",
      (p, v) => (p.content.reason_typed = v),
    ],
    [
      "number",
      "07-credit-note",
      "content.corrects.number",
      (p, v) => (p.content.corrects!.number = v),
    ],
    [
      "number",
      "07-credit-note",
      "content.corrects.earlier.0",
      (p, v) => (p.content.corrects!.earlier = [v]),
    ],
    [
      "number",
      "11-deposit-return-slip",
      "content.deposit_slip_numbers.0.number",
      (p, v) =>
        (p.content.deposit_slip_numbers = [{ number: v, amount: null }]),
    ],
    [
      "number",
      "13-invoice",
      "content.bill.papers.0.number",
      (p, v) => (p.content.bill!.papers[0]!.number = v),
    ],
    [
      "title",
      AGREEMENT,
      "content.agreement.vehicles.0.name",
      (p, v) => (vehicle(p).name = v),
    ],
    [
      "code",
      AGREEMENT,
      "content.agreement.vehicles.0.frame_number",
      (p, v) => (vehicle(p).frame_number = v),
    ],
    [
      "name",
      AGREEMENT,
      "content.agreement.vehicles.0.return_place",
      (p, v) => (vehicle(p).return_place = v),
    ],
    [
      "title",
      AGREEMENT,
      "content.agreement.vehicles.0.damage.0",
      (p, v) => (vehicle(p).damage = [v]),
    ],
    [
      "terms",
      AGREEMENT,
      "content.agreement.terms",
      (p, v) => (p.content.agreement!.terms = v),
    ],
  ];
  it.each(texts)("%s: %s, %s", (limit, name, field, edit) => {
    const most = limits[limit];
    expect(problems(change(name, (p) => edit(p, "x".repeat(most))))).toEqual(
      [],
    );
    expect(
      problems(change(name, (p) => edit(p, "x".repeat(most + 1)))),
    ).toEqual([`${field}: longer than ${most}`]);
  });
  it("lists too: lines, vehicles, damage, papers, earlier notes", () => {
    const of = <T>(value: T, n: number) =>
      Array.from({ length: n }, () => value);
    const over: [string, Paper][] = [
      [
        "content.lines",
        change(TAX, (p) => {
          p.content.lines = of(p.content.lines[0]!, limits.lines + 1);
        }),
      ],
      [
        "content.agreement.vehicles",
        change(AGREEMENT, (p) => {
          p.content.agreement!.vehicles = of(vehicle(p), limits.vehicles + 1);
        }),
      ],
      [
        "content.agreement.vehicles.0.damage",
        change(AGREEMENT, (p) => {
          vehicle(p).damage = of("x", limits.damage + 1);
        }),
      ],
      [
        "content.bill.papers",
        change("13-invoice", (p) => {
          const { bill } = p.content;
          bill!.papers = of(bill!.papers[0]!, limits.papers + 1);
        }),
      ],
      [
        "content.corrects.earlier",
        change("07-credit-note", (p) => {
          p.content.corrects!.earlier = of("CN-1", limits.papers + 1);
        }),
      ],
    ];
    for (const [field, paper] of over)
      expect(problems(paper).join(), field).toContain(`${field}: longer than`);
  });
  it("a heap of marks on one letter is no text", () => {
    expect(
      problems(
        change(TAX, (p) => {
          p.content.buyer.name = `a${"\u0301".repeat(200)}`;
        }),
      ),
    ).toEqual(["content.buyer.name: too many marks on one letter"]);
  });
  it("the names in the database's own limits fit", () => {
    // customers.full_name 200, local_address 500, locations.address 500,
    // email 320, payments.note 2,000.
    expect(limits.name).toBeGreaterThanOrEqual(200);
    expect(limits.address).toBeGreaterThanOrEqual(500);
    expect(limits.contact).toBeGreaterThanOrEqual(320);
    expect(limits.note).toBeGreaterThanOrEqual(2000);
  });
});

describe("the deposit return slip says where the deposit went", () => {
  const RETURN = "11-deposit-return-slip";
  it("taken, less kept, less returned, is what is still held", () => {
    expect(problems(sample(RETURN).paper)).toEqual([]);
    expect(
      problems(
        change(RETURN, (p) => (p.content.deposit_return!.taken = 300001)),
      ),
    ).toEqual(["content.deposit_return: doesn't add up to what is still held"]);
  });
  it("needed there, and nowhere else", () => {
    const only = "content.deposit_return: on a deposit return slip only";
    expect(
      problems(change(RETURN, (p) => (p.content.deposit_return = null))),
    ).toEqual([only]);
    expect(
      problems(
        change(
          "10-deposit-slip",
          (p) =>
            (p.content.deposit_return = {
              taken: 300000,
              kept: [],
              returned_earlier: 0,
            }),
        ),
      ),
    ).toEqual([only]);
  });
});

describe("a deposit return slip's own fields", () => {
  const RETURN = "11-deposit-return-slip";
  it("what was kept for a charge that is gone needs no charge, and then no title", () => {
    const kept = (title: string | null) =>
      problems(
        change(
          RETURN,
          (p) =>
            (p.content.deposit_return!.kept = [
              { charge: null, title, amount: 120000 },
            ]),
        ),
      );
    expect(kept(null)).toEqual([]);
    expect(kept("left mirror")).toEqual([
      "content.deposit_return.kept: a title without its charge",
    ]);
  });
  const slips = (value: Paper["content"]["deposit_slip_numbers"]) =>
    problems(change(RETURN, (p) => (p.content.deposit_slip_numbers = value)));
  const wrong = "content.deposit_slip_numbers: don't add up to what was taken";
  it("one slip: with its amount or without", () => {
    expect(slips([{ number: "DP-1", amount: null }])).toEqual([]);
    expect(slips([{ number: "DP-1", amount: 300000 }])).toEqual([]);
    expect(slips([{ number: "DP-1", amount: 200000 }])).toEqual([wrong]);
  });
  it("several: each with its amount, and they add up to what was taken", () => {
    const two = (one: number | null, other: number | null, number = "DP-2") =>
      slips([
        { number: "DP-1", amount: one },
        { number, amount: other },
      ]);
    expect(two(200000, 100000)).toEqual([]);
    expect(two(200000, 100001)).toEqual([wrong]);
    expect(two(300000, null)).toEqual([wrong]);
    expect(two(200000, 100000, "DP-1")).toEqual([
      "content.deposit_slip_numbers: a slip stands there twice",
    ]);
  });
  it("needed there, and null on every other kind", () => {
    const only =
      "content.deposit_slip_numbers: on a deposit return slip, and only there";
    expect(slips(null)).toEqual([only]);
    expect(slips([])).toEqual([only]);
    for (const { name } of samples.filter(
      (s) => s.paper.kind !== "deposit_return_slip",
    ))
      expect(
        problems(
          change(
            name,
            (p) =>
              (p.content.deposit_slip_numbers = [
                { number: "DP-1", amount: null },
              ]),
          ),
        ),
        name,
      ).toEqual([only]);
  });
});

describe("an order with a credit line, and an overpaid one", () => {
  /** Rental 1,500.00, brought back early: 500.00 less. */
  const early = (name: string) =>
    change(name, (p) => {
      p.currency = "THB";
      p.currency_exponent = 2;
      const line = sample(TAX).paper.content.lines[0]!;
      p.content.lines = [line, { ...line, title: "Early", amount: -50000 }];
      p.content.rate_groups = [
        { rate_bp: 700, gross: 100000, net: 93458, vat: 6542 },
      ];
      p.content.bill = {
        order_total: 100000,
        paid: 40000,
        due: 60000,
        credit: 0,
        due_on: null,
        papers: [],
        deposit: null,
      };
      p.total = p.kind === "invoice" ? 60000 : 100000;
    });
  it.each(["13-invoice", "14-order-summary-yen"])(
    "%s: a line may be below 0",
    async (name) => {
      expect(problems(early(name))).toEqual([]);
      await drawPaper(early(name), { test: true, copy: false });
    },
  );
  it("a rate group below 0, as text too, has the VAT of its size", () => {
    const paper = (vat: string, net: string) => {
      const p = early("14-order-summary-yen");
      p.content.lines[1]!.rates = [1000];
      p.content.rate_groups = [
        { rate_bp: 700, gross: 150000, net: 140187, vat: 9813 },
        { rate_bp: 1000, gross: "-50000", net, vat },
      ] as unknown as RateGroup[];
      return p;
    };
    expect(problems(paper("-4545", "-45455"))).toEqual([]);
    expect(problems(paper("4545", "-54545"))).toEqual([
      "content.rate_groups: not the VAT of the rate",
    ]);
    expect(problems(paper("-4549", "-45451"))).toEqual([
      "content.rate_groups: not the VAT of the rate",
    ]);
  });
  it("lines that cancel out leave their rate there with 0", () => {
    const p = early("14-order-summary-yen");
    p.content.lines[1]!.amount = -150000;
    p.content.rate_groups = [{ rate_bp: 700, gross: 0, net: 0, vat: 0 }];
    p.content.bill = {
      ...p.content.bill!,
      order_total: 0,
      paid: 0,
      due: 0,
    };
    p.total = 0;
    expect(problems(p)).toEqual([]);
  });
  it("made-up orders with credits, VAT inside and on top", () => {
    let state = 11;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
      const charges = Array.from({ length: 2 + next(40) }, (_, i) => {
        const made = vatFor(BigInt(1 + next(90000)), 700, round % 2 === 0);
        // Every third one is a credit: rounded on its size, then turned.
        const sign = i % 3 === 2 ? -1 : 1;
        return {
          gross: sign * Number(made.gross),
          vat: sign * Number(made.vat),
        };
      });
      const gross = charges.reduce((sum, c) => sum + c.gross, 0);
      if (gross < 0) continue;
      const vat = charges.reduce((sum, c) => sum + c.vat, 0);
      const p = early("14-order-summary-yen");
      const [line] = p.content.lines;
      p.content.lines = charges.map((c) => ({ ...line!, amount: c.gross }));
      p.content.rate_groups = [{ rate_bp: 700, gross, net: gross - vat, vat }];
      p.content.bill = {
        ...p.content.bill!,
        order_total: gross,
        paid: 0,
        due: gross,
      };
      p.total = gross;
      expect(problems(p), `round ${round}`).toEqual([]);
    }
  });
  it("a payment's paper has no line below 0", () => {
    const found = problems(
      change(TAX, (p) => {
        const line = p.content.lines[0]!;
        p.content.lines = [
          { ...line, amount: 200000 },
          { ...line, amount: -50000 },
        ];
      }),
    );
    expect(found).toEqual(["content.lines.1.amount: below 0"]);
  });
  it("overpaid: total less paid is due less credit, and one of them is 0", () => {
    const bill = (paid: number, due: number, credit: number) =>
      problems(
        change("14-order-summary-yen", (p) => {
          Object.assign(p.content.bill!, { paid, due, credit });
        }),
      );
    expect(bill(3300, 0, 0)).toEqual([]);
    expect(bill(4000, 0, 700)).toEqual([]);
    expect(bill(3000, 300, 0)).toEqual([]);
    expect(bill(4000, 0, 600)).toEqual([
      "content.bill: total less paid is not due less credit",
    ]);
    expect(bill(4000, 100, 800)).toEqual([
      "content.bill: due and credit at once",
    ]);
  });
  it("an invoice with nothing due is refused", () => {
    expect(
      problems(
        change("13-invoice", (p) => {
          Object.assign(p.content.bill!, { paid: 150000, due: 0 });
          p.total = 0;
        }),
      ),
    ).toEqual(["content.bill.due: an invoice asks for money"]);
  });
});

describe("an invoice says how to pay, and by when", () => {
  const INVOICE = "13-invoice";
  it("both may be missing", () => {
    expect(
      problems(
        change(INVOICE, (p) => {
          p.content.seller.how_to_pay = null;
          p.content.bill!.due_on = null;
        }),
      ),
    ).toEqual([]);
  });
  it("how to pay: too long or blank is refused by name", () => {
    const at = (text: string) =>
      problems(change(INVOICE, (p) => (p.content.seller.how_to_pay = text)));
    const most = limits.how_to_pay;
    expect(at("x".repeat(most))).toEqual([]);
    expect(at("x".repeat(most + 1))).toEqual([
      `content.seller.how_to_pay: longer than ${most}`,
    ]);
    expect(at(" ")).toEqual(["content.seller.how_to_pay: empty"]);
  });
  it("a due date that doesn't exist is refused", () => {
    expect(
      problems(change(INVOICE, (p) => (p.content.bill!.due_on = "2026-02-30"))),
    ).toEqual(["content.bill.due_on: not a date"]);
  });
  it.each(samples.filter((s) => s.paper.kind !== "invoice").map((s) => s.name))(
    "how to pay on %s is refused",
    (name) => {
      expect(
        problems(change(name, (p) => (p.content.seller.how_to_pay = "KBank"))),
      ).toEqual(["content.seller.how_to_pay: on an invoice only"]);
    },
  );
  it("a due date on an order summary is refused", () => {
    expect(
      problems(
        change(
          "14-order-summary-yen",
          (p) => (p.content.bill!.due_on = "2026-12-27"),
        ),
      ),
    ).toEqual(["content.bill.due_on: on an invoice only"]);
  });
});

describe("the version chooses the shape", () => {
  it("a new field in version 2 leaves version 1 readable, and is refused in it", () => {
    const one = templates[1]!;
    const two: TemplateVersion = {
      ...one,
      read: (value) => {
        const { extra, ...rest } = value as Paper & { extra?: string };
        if (extra === undefined)
          throw new PaperContentError(["extra: missing"]);
        return {
          ...one.read({ ...rest, template_version: 1 }),
          template_version: 2,
        };
      },
    };
    const versions = { 1: one, 2: two };
    const { paper } = sample(TAX);
    expect(parsePaper(paper, versions)).toEqual(paper);
    expect(
      parsePaper({ ...paper, template_version: 2, extra: "x" }, versions)
        .template_version,
    ).toBe(2);
    expect(() =>
      parsePaper({ ...paper, template_version: 2 }, versions),
    ).toThrow("extra: missing");
    expect(() => parsePaper({ ...paper, extra: "x" }, versions)).toThrow(
      PaperContentError,
    );
  });
  it.each([0, 99, "1", null, undefined])("%j is not one we have", (version) => {
    expect(
      problems({ ...sample(TAX).paper, template_version: version }),
    ).toEqual(["template_version: not one we have"]);
  });
});
