/**
 * A paper read from the database, checked before anything is drawn: every
 * field is there and of its kind, and the figures add up. A paper that
 * fails is not drawn. The message names the field, never what is in it: it
 * may be a person's name or address, and it goes to a log.
 */
import { z } from "zod";
import { formatDate, formatTime } from "./format";
import { paperKinds, type Paper } from "./content";

export class PaperContentError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`This paper can't be drawn: ${problems.join("; ")}`);
    this.name = "PaperContentError";
    this.problems = problems;
  }
}

const passes =
  (format: (value: string, language: "en") => string) => (value: string) => {
    try {
      return Boolean(format(value, "en"));
    } catch {
      return false;
    }
  };
const minor = z.int().min(0);
const text = z.string().min(1);
const date = z.string().refine(passes(formatDate), "not a date");
const time = z.string().refine(passes(formatTime), "not a local time");
const rate = z.int().min(0).max(10000).nullable();
const branch = z
  .discriminatedUnion("type", [
    z.strictObject({ type: z.literal("head_office") }),
    z.strictObject({ type: z.literal("branch"), number: text }),
  ])
  .nullable();

const paperShape = z.strictObject({
  kind: z.enum(paperKinds),
  template_version: z.int().min(1),
  number: text.nullable(),
  date,
  currency: z.string().regex(/^[A-Z]{3}$/),
  currency_exponent: z.int().min(0).max(4),
  total: minor,
  status: z.enum(["issued", "canceled"]),
  replaces: text.nullable(),
  content: z.strictObject({
    language: z.enum(["th", "en"]),
    seller: z.strictObject({
      legal_name: text,
      trade_name: text.nullable(),
      address: text,
      tax_id: text.nullable(),
      branch,
      phone: text.nullable(),
      email: text.nullable(),
      footer: text.nullable(),
    }),
    buyer: z.strictObject({
      name: text.nullable(),
      address: text.nullable(),
      tax_id: text.nullable(),
      branch,
      nationality: text.nullable(),
      passport_encrypted: text.nullable(),
    }),
    order: z.strictObject({ number: z.int().min(1), place: text.nullable() }),
    lines: z.array(
      z.strictObject({
        kind: z.enum(["charge", "advance", "returned", "deposit"]),
        charge: z
          .enum([
            "rental",
            "extension",
            "item",
            "damage",
            "lost_item",
            "fuel",
            "cleaning",
            "other",
          ])
          .nullable(),
        title: text.nullable(),
        plate: text.nullable(),
        starts: time.nullable(),
        ends: time.nullable(),
        quantity: z.int().min(1).nullable(),
        list_price: minor.nullable(),
        discount: minor.nullable(),
        amount: minor,
        rates: z.array(rate).min(1),
      }),
    ),
    rate_groups: z.array(
      z.strictObject({ rate_bp: rate, gross: minor, net: minor, vat: minor }),
    ),
    prices_include_vat: z.boolean(),
    payment: z
      .strictObject({
        method: z.enum([
          "cash",
          "transfer",
          "card",
          "promptpay",
          "deposit",
          "other",
        ]),
        at: time,
      })
      .nullable(),
    corrects: z
      .strictObject({
        number: text,
        date,
        figures: z
          .strictObject({ original: minor, right: minor, difference: minor })
          .nullable(),
        earlier: z.array(text),
      })
      .nullable(),
    reason: z
      .enum([
        "shorter_rental",
        "price_changed",
        "booking_canceled",
        "item_removed",
        "other",
      ])
      .nullable(),
    reason_typed: text.nullable(),
    deposit_slip_number: text.nullable(),
    deposit_held_after: minor.nullable(),
    bill: z
      .strictObject({
        order_total: minor,
        paid: minor,
        due: minor,
        papers: z.array(z.strictObject({ number: text, date, total: minor })),
      })
      .nullable(),
    agreement: z
      .strictObject({
        vehicles: z
          .array(
            z.strictObject({
              name: text,
              plate: text.nullable(),
              frame_number: text.nullable(),
              starts: time,
              ends: time,
              pickup_place: text.nullable(),
              return_place: text.nullable(),
              odometer: z
                .strictObject({
                  value: z.int().min(0),
                  unit: z.enum(["km", "mi"]),
                })
                .nullable(),
              fuel_eighths: z.int().min(0).max(8).nullable(),
              damage: z.array(text),
            }),
          )
          .min(1),
        deposit: minor,
        terms: text,
        terms_version: z.int().min(1),
      })
      .nullable(),
  }),
}) satisfies z.ZodType<Paper>;

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** The paper, if it can be right. Throws PaperContentError otherwise. */
export function parsePaper(value: unknown): Paper {
  const read = paperShape.safeParse(value);
  if (!read.success)
    throw new PaperContentError(
      read.error.issues.map((i) => `${i.path.join(".") || "paper"}: ${i.code}`),
    );
  const paper: Paper = read.data;
  const { kind, content } = paper;
  const problems: string[] = [];
  const must = (holds: boolean, problem: string) => {
    if (!holds) problems.push(problem);
  };

  const billed = kind === "invoice" || kind === "order_summary";
  const slip = kind === "deposit_slip" || kind === "deposit_return_slip";
  const agreement = kind === "agreement";
  const corrects = kind === "credit_note" || kind === "refund_receipt";
  const taxed = content.rate_groups.some((g) => (g.rate_bp ?? 0) > 0);

  must(
    (paper.number === null) === (agreement || kind === "order_summary"),
    "number: needed on this kind, or not allowed on it",
  );
  must(
    (content.agreement !== null) === agreement,
    "content.agreement: on an agreement only",
  );
  must(
    (content.bill !== null) === billed,
    "content.bill: on an invoice or order summary only",
  );
  must(
    (content.corrects !== null) === corrects,
    "content.corrects: on a credit note or refund receipt only",
  );
  must(
    (content.payment !== null) === !(billed || agreement),
    "content.payment: missing, or not allowed on this kind",
  );
  must(
    agreement || content.buyer.passport_encrypted === null,
    "content.buyer.passport_encrypted: on an agreement only",
  );

  // Kind and VAT: the paper follows the sale (the plan's section 2).
  if (kind === "tax_invoice" || kind === "credit_note") {
    must(taxed, "content.rate_groups: a tax paper has a VAT rate above 0");
    must(
      content.seller.tax_id !== null,
      "content.seller.tax_id: a tax paper names it",
    );
  }
  if (kind === "receipt" || kind === "refund_receipt")
    must(
      !taxed,
      "content.rate_groups: a paper with VAT is a tax invoice or credit note",
    );
  must(
    slip === (content.deposit_held_after !== null),
    "content.deposit_held_after: on a deposit slip only",
  );
  must(
    content.deposit_slip_number === null || kind === "deposit_return_slip",
    "content.deposit_slip_number: on a deposit return slip only",
  );

  // The figures.
  if (content.bill) {
    const { order_total, paid, due } = content.bill;
    must(
      order_total - paid === due,
      "content.bill: total less paid is not due",
    );
    must(
      paper.total === (kind === "invoice" ? due : order_total),
      "total: not the bill's",
    );
  }
  const whole = content.bill?.order_total ?? paper.total;
  if (agreement)
    must(content.lines.length === 0, "content.lines: an agreement has none");
  else
    must(
      sum(content.lines.map((l) => l.amount)) === whole,
      "content.lines: don't add up to the total",
    );
  if (slip || agreement)
    must(
      content.rate_groups.length === 0,
      "content.rate_groups: this kind has none",
    );
  else
    must(
      sum(content.rate_groups.map((g) => g.gross)) === whole,
      "content.rate_groups: don't add up to the total",
    );
  for (const g of content.rate_groups) {
    must(
      g.net + g.vat === g.gross,
      "content.rate_groups: net and VAT are not the gross",
    );
    must(
      (g.rate_bp ?? 0) > 0 || g.vat === 0,
      "content.rate_groups: VAT without a rate",
    );
  }
  must(
    content.lines.every((l) => (l.kind === "charge") === (l.charge !== null)),
    "content.lines: a charge says what sort it is, nothing else does",
  );
  must(
    content.lines.every((l) => (l.kind === "deposit") === slip),
    "content.lines: a deposit stands on a deposit slip, and nothing else does",
  );
  if (content.corrects) {
    const { figures } = content.corrects;
    must(
      (figures !== null) === (kind === "credit_note"),
      "content.corrects.figures: on a credit note only",
    );
    if (figures) {
      must(
        figures.original - figures.right === figures.difference,
        "content.corrects.figures: not the difference",
      );
      must(
        figures.difference === sum(content.rate_groups.map((g) => g.net)),
        "content.corrects.figures: not the note's value",
      );
    }
  }
  if (problems.length > 0) throw new PaperContentError(problems);
  return paper;
}
