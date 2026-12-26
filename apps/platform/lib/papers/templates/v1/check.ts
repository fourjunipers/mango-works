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
const whole = z.union([
  z.number(),
  z
    .string()
    .regex(/^(0|-?[1-9]\d{0,15})$/)
    .transform(Number),
]);
const minor = whole.pipe(z.int().min(0).max(limits.money));
/** Below 0 on an invoice or order summary only: a credit charge. */
const signed = whole.pipe(z.int().min(-limits.money).max(limits.money));
const text = (most: number) =>
  z.string().superRefine((value, at) => {
    const problem = textProblem(value, most);
    if (problem) at.addIssue({ code: "custom", message: problem.message });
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
        amount: signed,
        rates: z.array(rate).min(1).max(limits.rates),
      }),
      limits.lines,
    ),
    rate_groups: list(
      z.strictObject({
        rate_bp: rate,
        gross: signed,
        net: signed,
        vat: signed,
      }),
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
          "terminal",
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
        invoice_left: list(
          z.strictObject({ rate_bp: rate, net: signed, vat: signed }),
          limits.rates,
        ).nullable(),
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
    deposit_slip_numbers: list(
      z.strictObject({ number, amount: minor.nullable() }),
      limits.papers,
    ).nullable(),
    deposit_held_after: minor.nullable(),
    deposit_return: z
      .strictObject({
        taken: minor,
        kept: list(
          z.strictObject({
            charge: charge.nullable(),
            title: title.nullable(),
            amount: minor,
          }),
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
        credit: minor,
        due_on: date.nullable(),
        papers: list(
          z.strictObject({ number, date, total: signed }),
          limits.papers,
        ),
        deposit: z.strictObject({ held: minor, due: minor }).nullable(),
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
 * down here, like every sum a frozen paper is held to. An amount below 0
 * is rounded on its size.
 */
function vatInside(gross: number, bp: number | null): number {
  if (bp === null) return 0;
  if (gross < 0) return -vatInside(-gross, bp);
  const [g, r] = [BigInt(gross), BigInt(bp)];
  const whole = BigInt(10000) + r;
  const two = BigInt(2);
  return Number((two * g * r + whole) / (two * whole));
}

/**
 * A refund's VAT, the copy of platform_private.refund_vat() (migration
 * 20270101003210): all the refunds of an invoice together never take more
 * net or more VAT of a rate than the invoice has. `left` is what the invoice
 * had of the rate before this refund. The formula's VAT, but at least the
 * gross less the net left and at most the VAT left, and never below 0 or
 * above the gross. Where nothing is said of the rate, or the refund is more
 * than the invoice has left of it, the formula's alone.
 */
function refundVat(
  gross: number,
  bp: number | null,
  left: { net: number; vat: number } | undefined,
): number {
  const formula = vatInside(gross, bp);
  if (bp === null || bp === 0 || gross < 1 || !left) return formula;
  if (gross > left.net + left.vat) return formula;
  return Math.max(
    0,
    Math.min(gross, Math.max(gross - left.net, Math.min(formula, left.vat))),
  );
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

  // Where the deposit went.
  const back = content.deposit_return;
  must(
    (back !== null) === (kind === "deposit_return_slip"),
    "content.deposit_return: on a deposit return slip only",
  );
  const slips = content.deposit_slip_numbers;
  must(
    kind === "deposit_return_slip"
      ? slips !== null && slips.length > 0
      : slips === null,
    "content.deposit_slip_numbers: on a deposit return slip, and only there",
  );
  if (back && kind === "deposit_return_slip") {
    if (slips && slips.length > 0) {
      // One slip is the whole sum, said or not; several each say their part.
      const amounts = slips.map((s) => s.amount);
      must(
        amounts.length === 1 && amounts[0] === null
          ? true
          : amounts.every((a) => a !== null) &&
              sum(amounts.map((a) => a ?? 0)) === back.taken,
        "content.deposit_slip_numbers: don't add up to what was taken",
      );
      must(
        new Set(slips.map((s) => s.number)).size === slips.length,
        "content.deposit_slip_numbers: a slip stands there twice",
      );
    }
    must(
      back.kept.every((k) => k.charge !== null || k.title === null),
      "content.deposit_return.kept: a title without its charge",
    );
    must(
      back.taken -
        sum(back.kept.map((k) => k.amount)) -
        back.returned_earlier -
        paper.total ===
        content.deposit_held_after,
      "content.deposit_return: doesn't add up to what is still held",
    );
  }

  // The figures.
  if (content.bill) {
    const { order_total, paid, due, credit } = content.bill;
    must(
      order_total - paid === due - credit,
      "content.bill: total less paid is not due less credit",
    );
    must(due === 0 || credit === 0, "content.bill: due and credit at once");
    const { deposit } = content.bill;
    must(
      deposit === null || deposit.held > 0 || deposit.due > 0,
      "content.bill.deposit: nothing in it",
    );
    must(
      kind !== "invoice" || due > 0,
      "content.bill.due: an invoice asks for money",
    );
    must(
      paper.total === (kind === "invoice" ? due : order_total),
      "total: not the bill's",
    );
  }
  if (!billed) {
    for (const [i, line] of content.lines.entries())
      must(line.amount >= 0, `content.lines.${i}.amount: below 0`);
    for (const [i, group] of content.rate_groups.entries())
      for (const part of ["gross", "net", "vat"] as const)
        must(group[part] >= 0, `content.rate_groups.${i}.${part}: below 0`);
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
  // What a credit note says its invoice had left, rate by rate.
  const invoiceLeft = content.corrects?.invoice_left ?? null;
  const leftOf = (bp: number | null) => {
    const rows = (invoiceLeft ?? []).filter((l) => l.rate_bp === bp);
    return rows.length === 0
      ? undefined
      : { net: sum(rows.map((l) => l.net)), vat: sum(rows.map((l) => l.vat)) };
  };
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
    // A credit note that says what its invoice had left: the refund rule's
    // VAT for that, exactly, and nothing else.
    must(
      Math.abs(
        g.vat -
          (invoiceLeft
            ? refundVat(g.gross, g.rate_bp, leftOf(g.rate_bp))
            : vatInside(g.gross, g.rate_bp)),
      ) <= (billed ? content.lines.length : 0),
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
      content.corrects.invoice_left === null || kind === "credit_note",
      "content.corrects.invoice_left: on a credit note only",
    );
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
