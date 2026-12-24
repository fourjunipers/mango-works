/**
 * What a version 1 paper is: every field is there and of its kind, no text
 * is empty or longer than it may be, and the figures add up. The messages
 * name the field, never what is in it.
 */
import { z } from "zod";
import { formatDate, formatTime } from "../../format";
import { limits, paperKinds, type Paper } from "../../content";
import { currencyDecimals } from "../../decimals";
import { PaperContentError } from "../../errors";
import { textProblem } from "../../thai";

const passes =
  (format: (value: string, language: "en") => string) => (value: string) => {
    try {
      return Boolean(format(value, "en"));
    } catch {
      return false;
    }
  };
/** The database's own functions write whole numbers as text: "150000". */
const minor = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^(0|[1-9]\d{0,15})$/)
      .transform(Number),
  ])
  .pipe(z.int().min(0).max(limits.money));
const text = (most: number) =>
  z.string().superRefine((value, at) => {
    const message = textProblem(value, most);
    if (message) at.addIssue({ code: "custom", message });
  });
const name = text(limits.name);
const address = text(limits.address);
const title = text(limits.title);
const number = text(limits.number);
const code = text(limits.code);
const contact = text(limits.contact);
const list = <T extends z.ZodType>(of: T, most: number) =>
  z.array(of).max(most, `longer than ${most}`);
const date = z.string().refine(passes(formatDate), "not a date");
const time = z.string().refine(passes(formatTime), "not a local time");
const rate = z.int().min(0).max(10000).nullable();
const branch = z
  .discriminatedUnion("type", [
    z.strictObject({ type: z.literal("head_office") }),
    z.strictObject({ type: z.literal("branch"), number: code }),
  ])
  .nullable();

const charge = z.enum([
  "rental",
  "extension",
  "item",
  "damage",
  "lost_item",
  "fuel",
  "cleaning",
  "other",
]);

const paperShape = z.strictObject({
  kind: z.enum(paperKinds),
  template_version: z.literal(1),
  number: number.nullable(),
  date,
  currency: z.string().regex(/^[A-Z]{3}$/),
  currency_exponent: z.int(),
  total: minor,
  status: z.enum(["issued", "canceled"]),
  replaces: number.nullable(),
  content: z.strictObject({
    language: z.enum(["th", "en"]),
    seller: z.strictObject({
      legal_name: name,
      trade_name: name.nullable(),
      address,
      tax_id: code.nullable(),
      branch,
      phone: contact.nullable(),
      email: contact.nullable(),
      footer: text(limits.footer).nullable(),
      how_to_pay: text(limits.how_to_pay).nullable(),
    }),
    buyer: z.strictObject({
      name: name.nullable(),
      address: address.nullable(),
      tax_id: code.nullable(),
      branch,
      nationality: name.nullable(),
      passport_encrypted: text(limits.encrypted).nullable(),
    }),
    order: z.strictObject({ number: z.int().min(1), place: name.nullable() }),
    lines: list(
      z.strictObject({
        kind: z.enum(["charge", "advance", "returned", "deposit"]),
        charge: charge.nullable(),
        title: title.nullable(),
        plate: code.nullable(),
        starts: time.nullable(),
        ends: time.nullable(),
        quantity: z.int().min(1).nullable(),
        list_price: minor.nullable(),
        discount: minor.nullable(),
        amount: minor,
        rates: z.array(rate).min(1).max(limits.rates),
      }),
      limits.lines,
    ),
    rate_groups: list(
      z.strictObject({ rate_bp: rate, gross: minor, net: minor, vat: minor }),
      limits.rates,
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
        number,
        date,
        figures: z
          .strictObject({ original: minor, right: minor, difference: minor })
          .nullable(),
        earlier: list(number, limits.papers),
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
    reason_typed: text(limits.note).nullable(),
    deposit_slip_number: number.nullable(),
    deposit_held_after: minor.nullable(),
    deposit_return: z
      .strictObject({
        taken: minor,
        kept: list(
          z.strictObject({ charge, title: title.nullable(), amount: minor }),
          limits.lines,
        ),
        returned_earlier: minor,
      })
      .nullable(),
    bill: z
      .strictObject({
        order_total: minor,
        paid: minor,
        due: minor,
        due_on: date.nullable(),
        papers: list(
          z.strictObject({ number, date, total: minor }),
          limits.papers,
        ),
      })
      .nullable(),
    agreement: z
      .strictObject({
        vehicles: list(
          z.strictObject({
            name: title,
            plate: code.nullable(),
            frame_number: code.nullable(),
            starts: time,
            ends: time,
            pickup_place: name.nullable(),
            return_place: name.nullable(),
            odometer: z
              .strictObject({
                value: z.int().min(0),
                unit: z.enum(["km", "mi"]),
              })
              .nullable(),
            fuel_eighths: z.int().min(0).max(8).nullable(),
            damage: list(title, limits.damage),
          }),
          limits.vehicles,
        ).min(1),
        deposit: minor,
        terms: text(limits.terms),
        terms_version: z.int().min(1),
      })
      .nullable(),
  }),
}) satisfies z.ZodType<Paper>;

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Letters in all the texts together. */
const lettersIn = (value: unknown): number =>
  typeof value === "string"
    ? value.length
    : value && typeof value === "object"
      ? sum(Object.values(value).map(lettersIn))
      : 0;

/**
 * The ledger's own sum (platform_private.payment_vat(), and vatOfGross() in
 * @mango/core/payment-vat): the VAT inside a gross amount, half up. Written
 * down here, like every sum a frozen paper is held to.
 */
function vatInside(gross: number, bp: number | null): number {
  if (bp === null) return 0;
  const [g, r] = [BigInt(gross), BigInt(bp)];
  const whole = BigInt(10000) + r;
  const two = BigInt(2);
  return Number((two * g * r + whole) / (two * whole));
}

/** The paper, if it can be right. Throws PaperContentError otherwise. */
export function readPaper(value: unknown): Paper {
  const read = paperShape.safeParse(value);
  if (!read.success)
    throw new PaperContentError(
      read.error.issues.map(
        (i) =>
          `${i.path.join(".") || "paper"}: ${
            // Zod's own words may quote what was sent; ours never do.
            i.code === "custom" ||
            (i.code === "too_big" && i.origin === "array")
              ? i.message
              : i.code
          }`,
      ),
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
    lettersIn(paper) <= limits.paper,
    `paper: longer than ${limits.paper} letters`,
  );
  must(
    paper.currency_exponent === currencyDecimals(paper.currency),
    "currency_exponent: not the currency's",
  );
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
    kind === "invoice" || content.seller.how_to_pay === null,
    "content.seller.how_to_pay: on an invoice only",
  );
  must(
    kind === "invoice" || !content.bill?.due_on,
    "content.bill.due_on: on an invoice only",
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

  // Where the deposit went.
  const back = content.deposit_return;
  must(
    (back !== null) === (kind === "deposit_return_slip"),
    "content.deposit_return: on a deposit return slip only",
  );
  if (back && kind === "deposit_return_slip")
    must(
      back.taken -
        sum(back.kept.map((k) => k.amount)) -
        back.returned_earlier -
        paper.total ===
        content.deposit_held_after,
      "content.deposit_return: doesn't add up to what is still held",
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
    // Once per rate on a payment's paper, so exact. An order's paper adds up
    // its charges, each rounded by itself: a satang for each line at most.
    must(
      Math.abs(g.vat - vatInside(g.gross, g.rate_bp)) <=
        (billed ? content.lines.length : 0),
      "content.rate_groups: not the VAT of the rate",
    );
  }
  const rates = new Set(content.rate_groups.map((g) => g.rate_bp));
  must(
    rates.size === content.rate_groups.length,
    "content.rate_groups: a rate stands there twice",
  );
  // A free line put nothing into any group.
  must(
    slip ||
      content.lines.every(
        (l) => l.amount === 0 || l.rates.every((r) => rates.has(r)),
      ),
    "content.lines: a rate that is not among content.rate_groups",
  );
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
