/**
 * What a paper holds: the one place where the database ("MW Papers", parts
 * 1.2 and 1.3) and the PDF (part 1.1) meet. The database writes a `Paper`
 * once, when the paper is issued; drawPaper() (draw.ts) draws it, today and
 * in five years, from nothing else. So everything that is printed is here
 * and nothing is looked up while drawing: no product, no price, no shop
 * setting, no language table of Node's.
 *
 * Rules for whoever writes one:
 *  - Keys are snake_case, as in the outbox's payloads, because SQL builds it.
 *  - **Money is a whole number of the currency's smallest unit** (satang;
 *    yen as they are), never negative: the kind of paper says which way the
 *    money went. One exception: a credit charge's line, and a rate group, on
 *    an invoice or order summary (`SignedMinor`). **A jsonb number, or the same whole number as text**
 *    ("150000"), as platform_private.payment_vat() writes it: parsePaper()
 *    hands on numbers. At most `limits.money`.
 *  - **Text is never empty**, not even a space or an invisible sign: what
 *    isn't there is null. No text is longer than `limits` says.
 *  - **Dates and times are the local ones of the order's place**, as text
 *    with no zone ("2026-12-24", "2026-12-24T10:00"): worked out when the
 *    paper is issued, so a later change of the place's time zone, or of the
 *    zone tables, can't move them.
 *  - **Personal details are fields of their own** (`buyer.*`,
 *    `reason_typed`), never part of a sentence or of a line's title, so that
 *    "Delete customer" can set each to null and the paper still draws.
 *  - A field that doesn't apply is null, never left out. parsePaper()
 *    (check.ts) refuses a paper with a field missing, one too many, or with
 *    figures that don't add up: better no PDF than a wrong tax paper.
 *
 * A new field: bump `template_version`, never change what version 1 reads.
 */

/**
 * The most a paper may hold, in letters or entries: generous, and above what
 * the database's own tables allow. A paper over one is refused.
 * **Raise one if need be, never lower it**: papers already issued may be as
 * long.
 */
export const limits = {
  /** A paper's number. */
  number: 40,
  /** Names of people, shops, places and nationalities. */
  name: 300,
  address: 600,
  /** Tax ID, branch, plate, frame number, passport number. */
  code: 60,
  /** Phone, email. */
  contact: 320,
  /** And three lines when printed. */
  footer: 500,
  /** And three lines when printed. */
  how_to_pay: 300,
  /** A line's, a vehicle's, one piece of damage. */
  title: 500,
  /** A typed reason. */
  note: 2000,
  /** The passport number as file storage encrypts it. */
  encrypted: 1000,
  /** The shop's own words, their break points counted. */
  terms: 40_000,
  /** All of a paper's texts together. */
  paper: 80_000,
  /** Marks on one letter. */
  marks: 4,
  lines: 500,
  rates: 20,
  vehicles: 50,
  /** Pieces of damage on one vehicle. */
  damage: 40,
  /** Papers a bill lists, and earlier notes on one invoice. */
  papers: 200,
  /** Smallest units: wider amounts would be parted over two lines. */
  money: 999_999_999_999,
} as const;

/** The kinds, and the letters of their numbers (the plan's section 5). */
export const paperKinds = [
  "tax_invoice", // TI  tax invoice / receipt, one paper
  "receipt", // RC  no VAT in it
  "credit_note", // CN  money given back on a tax invoice
  "refund_receipt", // RF  money given back on a receipt
  "deposit_slip", // DP  a deposit taken; not a sale
  "deposit_return_slip", // DR  a deposit given back
  "invoice", // INV a bill for what is still owed; not a tax paper
  "agreement", //     the rental agreement; no number series
  "order_summary", //     the invoice's layout, unnumbered, "not a receipt"
] as const;
export type PaperKind = (typeof paperKinds)[number];

/** Whole smallest units: 150000 is ฿1,500.00; 3300 is ¥3,300. */
export type Minor = number;
/** The same, and below 0 on an invoice or order summary. */
export type SignedMinor = number;
/** "2026-12-24", at the order's place. */
export type LocalDate = string;
/** "2026-12-24T10:00", at the order's place, 24 hours, no zone. */
export type LocalTime = string;
/** 700 is 7%. 0 is "0%". null is "no VAT" (not taxable). */
export type RateBp = number | null;

export type Paper = {
  // Columns of `documents` -------------------------------------------------------------
  kind: PaperKind;
  /** Which template draws it (templates/index.ts). Old ones stay. */
  template_version: number;
  /** "TI-2026-00042". null for an agreement and an order summary. */
  number: string | null;
  /** The paper's date: the day the money was received or given back. */
  date: LocalDate;
  /** ISO 4217. */
  currency: string;
  /**
   * The currency's own decimals, by the platform's list
   * (currencyExponent()): 2 THB, 0 JPY. Any other is refused.
   */
  currency_exponent: number;
  /**
   * What the paper is for. The payment's `amount`, to the unit. An invoice:
   * what is still owed. An agreement: the order's price. An order summary:
   * the order's total.
   */
  total: Minor;
  status: "issued" | "canceled";
  /** The number of the canceled paper this one stands in for. */
  replaces: string | null;

  // The frozen content (`documents.content`) ------------------------------------------
  content: PaperContent;
};

export type PaperContent = {
  /**
   * "th" prints Thai labels with English beside them, "en" English only.
   * Not the language of what people typed, which is printed as it is.
   */
  language: "th" | "en";
  seller: Seller;
  buyer: Buyer;
  order: {
    /** The order's own number, shown as "#1042". */
    number: number;
    /** The place the rental starts at, as named that day. */
    place: string | null;
  };
  /**
   * What the money was for. **Their `amount`s add up to the paper's
   * `total`** (for an invoice or order summary: to `bill.order_total`).
   * Empty for an agreement, which has `agreement.vehicles`.
   */
  lines: PaperLine[];
  /**
   * The payment's stored `rate_groups`, unchanged, amounts as text and "no
   * VAT" last. Their `gross` add up to `total` (invoice, order summary:
   * `bill.order_total`), and each rate stands once. **The VAT is the rate's**
   * by payment_vat()'s formula: to the unit on a payment's paper; on an
   * invoice or order summary, whose charges were each rounded by themselves,
   * within one unit for each line. There a group may be below 0 (its VAT is
   * that of its size, below 0 too), and a rate whose lines cancel out stays,
   * with a gross of 0. Empty for deposit slips and agreements.
   */
  rate_groups: RateGroup[];
  /** Whether the shop's prices include VAT: how `list_price` is worded. */
  prices_include_vat: boolean;
  /** How the money moved. null for agreement, invoice, order summary. */
  payment: PaymentDetails | null;
  /** Credit note and refund receipt: the paper it corrects. Else null. */
  corrects: Corrects | null;
  /** Why it was made: words of ours, printed in the paper's language. */
  reason: PaperReason | null;
  /** Why, as somebody typed it. **Personal: may be erased.** */
  reason_typed: string | null;
  /**
   * Deposit return slip: every deposit slip that `deposit_return.taken`
   * comes from, oldest first, each once. Several each say their amount, and
   * these add up to `taken`; one alone may leave it null. null on every
   * other kind.
   */
  deposit_slip_numbers: { number: string; amount: Minor | null }[] | null;
  /** Deposit slips: what the shop still holds after this paper. */
  deposit_held_after: Minor | null;
  /** Deposit return slip: where the deposit went. Else null. */
  deposit_return: DepositReturn | null;
  /** Invoice and order summary. Else null. */
  bill: Bill | null;
  /** The rental agreement. Else null. */
  agreement: Agreement | null;
};

export type Seller = {
  legal_name: string;
  /** The shop's everyday name, when it differs from the legal one. */
  trade_name: string | null;
  /** Lines are split at "\n". */
  address: string;
  tax_id: string | null;
  /** Thai law asks for it on a tax invoice: head office, or which branch. */
  branch: Branch | null;
  phone: string | null;
  email: string | null;
  /**
   * The shop's own last lines on every paper, three printed ones at most;
   * blank lines are dropped. **A text of the shop's (this, `how_to_pay`)
   * that shopTextProblems() (shop-texts.ts) has not measured is never frozen
   * into a paper**: the paper would have its number and never be printed.
   */
  footer: string | null;
  /**
   * Invoice only, null on every other kind: how to pay, in the shop's own
   * words ("KBank 000-0-00000-0, Sample Scooters Co., Ltd."), three printed
   * lines at most. null prints nothing.
   *
   * **Typed in Settings, Documents, by the owner only and with a history
   * line, because whoever changes a bank account there changes where money
   * goes.**
   */
  how_to_pay: string | null;
};

export type Branch =
  | { type: "head_office" }
  /** The five digits the shop is registered with, "00001". */
  | { type: "branch"; number: string };

export type Buyer = {
  /**
   * `order_buyers`, else the customer's name. null: "Walk-in customer", in
   * the paper's language. Never erased from a paper that is kept.
   */
  name: string | null;
  /** Personal: may be erased. */
  address: string | null;
  /** Personal: may be erased. */
  tax_id: string | null;
  branch: Branch | null;
  /** Printed on the agreement only. Kept after a delete. */
  nationality: string | null;
  /**
   * Agreement only: the passport number as file storage encrypts it, never
   * in clear. The PDF route decrypts it and hands it to drawPaper() as
   * `passportNumber`; this field is never printed and its presence alone
   * prints nothing. Personal: may be erased.
   */
  passport_encrypted: string | null;
};

export type ChargeSort =
  | "rental"
  | "extension"
  | "item"
  | "damage"
  | "lost_item"
  | "fuel"
  | "cleaning"
  | "other";

export type PaperLine = {
  /**
   * charge    a charge of the order, with the part of the money it got
   * advance   money on no charge: "Paid in advance"
   * returned  a refund's money that no charge gave back: "Money returned"
   * deposit   a deposit slip's one line
   */
  kind: "charge" | "advance" | "returned" | "deposit";
  /** charge: what sort, for our own words before the title. Else null. */
  charge: ChargeSort | null;
  /** charge: the product's name or the charge's text, that day. Else null. */
  title: string | null;
  /** Every vehicle the charge was for, "1AB 1234, 2CD 5678"; null: none, or one is not known. */
  plate: string | null;
  starts: LocalTime | null;
  ends: LocalTime | null;
  /** null: not counted (a part payment of several things). */
  quantity: number | null;
  /** The whole line's price before any discount. Shown under the title. */
  list_price: Minor | null;
  /** What was taken off, above 0. Shown under the title. */
  discount: Minor | null;
  /**
   * What this paper's money put on the line, **VAT included**. Below 0 only
   * on an invoice or order summary: a credit charge ("early return").
   */
  amount: SignedMinor;
  /**
   * The rates in it. Two for a charge that is taxed in part. Each is one of
   * `rate_groups`, "no VAT" too (a line of 0 may name any; a deposit slip
   * has no groups).
   */
  rates: RateBp[];
};

export type RateGroup = {
  rate_bp: RateBp;
  gross: SignedMinor;
  net: SignedMinor;
  vat: SignedMinor;
};

export type PaymentDetails = {
  /** "card": confirmed by a provider. "terminal": the bank's terminal on the counter. */
  method:
    | "cash"
    | "transfer"
    | "card"
    | "promptpay"
    | "terminal"
    | "deposit"
    | "other";
  /** When it was received or given back. */
  at: LocalTime;
};

export type Corrects = {
  /** The number of the tax invoice or receipt the money was paid on. */
  number: string;
  date: LocalDate;
  /**
   * Credit note only (null on a refund receipt), all before VAT: what the
   * invoice was worth, what is right, and the difference. A second note
   * starts from what the first one left (the plan's section 3).
   */
  figures: { original: Minor; right: Minor; difference: Minor } | null;
  /** Numbers of earlier notes on the same paper, oldest first. */
  earlier: string[];
  /**
   * Credit note only, and never printed: what the invoice still had of each
   * rate, before VAT and in VAT, before this note. All the refunds of an
   * invoice together never take more net or more VAT of a rate than the
   * invoice has, so the note that empties a rate takes exactly what is
   * left, which may be a satang off the formula (300.00 with 7% inside as
   * 100.00 and 200.00: the second note has VAT 13.09, not 13.08). The
   * check works the note's VAT out from these figures, to the unit. null:
   * nothing is said of the invoice, and the VAT is the formula's exactly.
   */
  invoice_left: { rate_bp: number | null; net: Minor; vat: Minor }[] | null;
};

export type PaperReason =
  | "shorter_rental"
  | "price_changed"
  | "booking_canceled"
  | "item_removed"
  | "other";

/**
 * A deposit return slip says where the whole deposit went:
 * `taken` − `kept` − `returned_earlier` − the slip's `total`
 * = `deposit_held_after`.
 */
export type DepositReturn = {
  /** Every deposit taken on the order until then. */
  taken: Minor;
  /**
   * What the shop kept, one entry for each charge it paid. The charge was
   * removed later: `charge` and `title` are null, and the slip says "Moved
   * to the order's credit".
   */
  kept: {
    charge: ChargeSort | null;
    /** The charge's text, as on its receipt. **Never a person's name.** */
    title: string | null;
    amount: Minor;
  }[];
  /** Given back on slips before this one. */
  returned_earlier: Minor;
};

export type Bill = {
  order_total: Minor;
  paid: Minor;
  /**
   * What is still owed; the `total` of an invoice, and then above 0:
   * order_total − paid = due − credit, and one of the two is 0.
   */
  due: Minor;
  /** What was paid beyond the order's total. */
  credit: Minor;
  /**
   * Invoice: the day the oldest open charge is or was due, by the order's
   * own rules. null prints nothing. Always null on an order summary.
   */
  due_on: LocalDate | null;
  /**
   * The payments' papers of the order that still count, in the order they
   * were made. Below 0: money given back. No deposit slip: see `deposit`.
   */
  papers: { number: string; date: LocalDate; total: SignedMinor }[];
  /**
   * The deposit, which is no sale and in none of the sums above: what the
   * shop still holds, and what is still to pay. null: neither.
   */
  deposit: { held: Minor; due: Minor } | null;
};

export type Agreement = {
  vehicles: AgreementVehicle[];
  /** Deposit to be held, or held already. */
  deposit: Minor;
  /**
   * The shop's own words, in the version it had that day. Thai text gets
   * its break points when issued: withBreakPoints() (thai.ts) puts a
   * zero-width space (U+200B) between words, which is never printed.
   * Blank lines part paragraphs. **Never a personal detail in here.**
   */
  terms: string;
  /** The version of the shop's words. */
  terms_version: number;
};

export type AgreementVehicle = {
  name: string;
  plate: string | null;
  frame_number: string | null;
  starts: LocalTime;
  ends: LocalTime;
  pickup_place: string | null;
  return_place: string | null;
  /** As recorded at pickup; null prints a line to fill in by hand. */
  odometer: { value: number; unit: "km" | "mi" } | null;
  /** Eighths of a tank, 0 to 8. */
  fuel_eighths: number | null;
  /** Known damage, one entry each. */
  damage: string[];
};
