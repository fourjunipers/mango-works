/**
 * The ledger's rules stand in one more place, and nobody forgets it (the
 * sales plan's section 5, "No figure in two places", points 5 to 7).
 *
 *  - Every function of the database that reads the ledger, straight from
 *    platform.payments or through a function that adds it up, is on a list
 *    here, reviewed. A new one fails until someone has looked at it.
 *  - Every function that holds a money rule sales_moves() repeats is pinned
 *    by the md5 of its body. A change fails with "check sales_moves()":
 *    change sales_moves() with it (root CLAUDE.md), run
 *    sales-parity.test.ts, then put the new md5 here.
 *  - Every kind of ledger row, and every pair of a reversal and what it
 *    reverses, is named in sales_moves().
 *
 * These are pins: they pass on the day they are written. Each has a test
 * beside it that shows it fail, in a transaction that is rolled back.
 */
import { describe, expect, it } from "vitest";
import { sqlValue } from "./helpers";

/** Statements first, then the query, all rolled back. */
const after = (statements: string, query: string) =>
  sqlValue(`begin;\n${statements}\n\\echo ANSWER\n${query}\nrollback;`)
    .split("ANSWER\n")[1]
    .split("\n")
    .filter((line) => line !== "" && line !== "ROLLBACK");

// ------------------------------------------------------------ who reads the ledger

/** The ways to the ledger's money. */
const SOURCES = [
  "platform\\.payments\\M",
  "\\mpayment_money\\(",
  "\\morder_money_core\\(",
  "\\mdeposit_left\\(",
  "\\mcash_moves\\(",
  "\\morder_balances?\\(",
  "\\mcustomer_order_money\\(",
  "\\msales_moves\\(",
  "payment_allocations\\M",
  "\\morder_money\\(",
  "\\morder_view\\(",
];

const READERS = `
  select n.nspname || '.' || p.proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'platform', 'platform_private')
    and regexp_replace(p.prosrc, '--[^\\n]*', '', 'g') ~* '${SOURCES.join("|")}'
  group by 1 order by 1;`;

/**
 * Reviewed: what each does with the ledger's money. "Its own sum" is a
 * second copy of a rule, and says what holds it to the others.
 */
const REVIEWED: Record<string, string> = {
  // The reports.
  "platform.sales_summary":
    'Adds up sales_moves() and nothing else; the ledger itself only says which payment was undone (typed_wrong), for the count "Orders that paid", in no amount. undo-payment-day.test.ts.',
  "platform.sales_rows":
    "Hands on sales_moves()'s rows, a page at a time; the ledger itself only says where the next row can be, and the allocations only what extra charge a row's money went to: a name, in no figure. sales-rows.test.ts, sales-staff-charges.test.ts.",
  "platform.sales_cash_check":
    "Adds up sales_moves()'s cash rows of one day beside the close's own figures; a remainder is an error. sales-cash-check.test.ts.",
  "platform.money_owed":
    "Its own sum of open, credit and deposits held: order_money_core()'s rules for a whole shop. money-owed.test.ts, sales-parity.test.ts.",
  "platform_private.booking_mail_facts":
    "One order's own total, deposit and what is still to be brought, for the mails about an online booking: order_money_core()'s figures.",
  "platform.canceled_orders_holding":
    "money_owed()'s credit and deposits held, for canceled orders alone: canceled-orders-holding.test.ts holds the two together.",
  "platform_private.sales_moves":
    "The one place a sign is decided for a report. sales-parity.test.ts.",
  "platform_private.sales_unknown":
    "Names sales_moves() in its error; reads nothing.",

  // An order's money: the rules sales_moves() repeats, pinned below.
  "platform_private.order_money_core": "The order's figures.",
  "platform_private.order_balance": "What an order owes.",
  "platform_private.order_balances": "The same for many orders.",
  "platform_private.payment_money": "What is left of each payment.",
  "platform_private.payment_free_parts":
    "What is left of one payment, by VAT rate.",
  "platform_private.deposit_left": "What is left of a deposit or a card hold.",

  // Its own sum, on the list by name.
  "platform_private.customer_order_money":
    "Its own sum of paid and deposits, per customer: customer-profiles-totals.test.ts, and sales-parity.test.ts per customer.",
  "platform.customer_view": "Adds up customer_order_money().",
  "platform.anonymise_customer":
    "Asks customer_order_money() which orders hold a deposit, owe or have credit, to refuse the delete or have it acknowledged. Writes no ledger row.",

  // Signed agreements (20270101003730): a read that nothing calls yet.
  "platform_private.agreements_to_clean":
    "Asks customer_order_money() whether an order's money is settled, to say that an old agreement has to wait. In no figure. agreement-pdf.test.ts.",

  // Restore of an online booking (20270101004030).
  "platform.restore_order":
    "Asks only whether the order has a payment row at all, to tell a booking from a hold that was never paid. Adds up nothing. restore-online.test.ts.",
  "platform_private.restore_money":
    "Takes back what was kept at the cancel, row by row; asks payment_money() only whether a payment still stands. Adds up nothing. restore-money.test.ts.",

  // The cash close.
  "platform_private.cash_moves":
    "Its own signs, for the drawer: sales-parity.test.ts, row by row.",
  "platform.cash_close_preview":
    "Its own sum of today's other takings: sales-parity.test.ts.",
  "platform.close_cash": "Adds up cash_moves().",

  // One order's page, lists and answers: they show rows, or the figures above.
  "platform.order_view":
    "Shows the rows, and each row's own VAT: sales-parity.test.ts.",
  "platform.order_money": "Answers order_money_core().",
  "platform.order_history": "Shows the rows, with no total of money.",
  "platform.order_list": "Shows each order's balance.",
  "platform.customer_orders": "Shows each order's balance.",
  "platform.today_board": "Shows each order's balance.",
  "platform_private.order_deposits":
    "Shows an order's deposits, and what is left of each.",
  "platform_private.ledger_answer":
    "The answer of a ledger call: the row and the balance.",
  "platform_private.ledger_repeat": "Finds the row an earlier call wrote.",

  // What a charge has had paid on it: bills, not money received.
  "platform_private.charge_parts":
    "A charge's VAT parts, and what is placed on each.",
  "platform_private.order_charge_money":
    "Each charge of an order: its total, what is placed, what is open.",
  "platform_private.order_charges_guard":
    "Refuses a change of a charge that holds money.",
  "platform_private.replace_charges":
    "Asks whether a charge holds money; since 20270101002950 it refuses to replace a staff charge. Writes no ledger row.",
  // The pencil on a saved order (20270101004020).
  "platform.change_line_price":
    "Compares what is placed on each live charge with what the app priced from, to refuse a price worked out from older figures. In no figure; writes no ledger row. saved-price.test.ts.",
  // Extra charges typed by staff (20270101002950). Each writes or asks about
  // a bill; a sale is money that moved, so sales_moves() stays right. What
  // moves with them is placed by apply_order_credit(), pinned below, whose
  // only rows are credit_applied: "nothing" in sales_moves().
  "platform_private.add_staff_charge_core":
    "Asks order_charge_money() and order_balance() what is open, to answer. Writes a charge, no ledger row. sales-staff-charges.test.ts.",
  "platform.void_staff_charge":
    "Answers order_balance(). Voids a charge that holds no money. sales-staff-charges.test.ts.",
  "platform_private.staff_charge_has_money":
    "One charge: whether anything but the order's own credit is placed on it, to refuse the void.",

  // The refund rule (papers 1.R, 20270101003210). Reads that record_refund()
  // asks; what they answer lands in the refund's own row, and sales_moves()
  // reads that row.
  "platform_private.payment_invoice_left":
    "What one payment's invoice has left of each rate, to choose the payment a refund is recorded on. In no figure.",
  "platform_private.payment_vat_left":
    "What one payment's invoice has left in net and VAT, to split a refund's VAT. The split is stored on the refund's row, which sales_moves() reads.",
  "platform_private.refund_credit_payers":
    "Which payments paid the charge a credit credits: ids, no sum.",

  // Papers (1.2, 20270101003220). Each shows one row's own amount and VAT on
  // paper, or says which rows have one. None writes a ledger row, and none
  // is read by a report.
  "platform_private.issue_payment_paper":
    "The trigger: which rows of this transaction are due a paper. No sum.",
  "platform_private.papers_make":
    "Takes the rows' locks and writes their papers. No sum.",
  "platform_private.paper_due": "Which kind of paper one row is due. No sum.",
  "platform_private.paper_corrects": "Which paper a refund names. No sum.",
  "platform_private.paper_deposit_slip":
    "Which slip a deposit row belongs to. No sum.",
  "platform_private.paper_content":
    "One row's own amount, VAT and allocations, and on a deposit's slip its own sum of one order's deposit held, printed there and in no report: papers.test.ts holds it to order_money_core().",
  "platform_private.papers_missing":
    "The rows that have no paper: a list, no sum.",
  "platform.make_missing_paper": "Finds one row and makes its paper. No sum.",
  "platform.order_documents": "Shows an order's rows and their papers. No sum.",
  "platform.papers_list":
    "Shows a shop's papers, and the rows to look at. No sum of the ledger.",
  // Papers 1.3 (20270101003650).
  "platform_private.order_took_money":
    "Whether an order has any payment or deposit row that was not undone: yes or no, no sum.",
  "platform_private.order_has_papers":
    "Whether an order has a paper of an entry that was not undone: yes or no, no sum.",
  "platform.reissue_document":
    "Locks the papers' payments; the figures are the old paper's own. No sum.",

  // The writers: they add up one order to decide what may be written.
  "platform_private.record_payment": "Writes.",
  "platform.take_order_money":
    "Looks up two rows by their keys, to know a request sent again; its two rows are written by record_payment() and record_deposit(). It compares what the window showed with order_balance() and order_deposits() and adds up nothing itself. take-order-money-shown.test.ts.",
  "platform_private.record_refund": "Writes; adds up what may be given back.",
  "platform.refund_order":
    "Adds up what the order's payments have left, to refuse a refund above it, and reads the refund's own rows to answer. Its refund rows are written by record_refund(); its own rows are credit_applied, 'nothing' in sales_moves(). refund-order.test.ts holds Sales of the day to the amount.",
  "platform.undo_payment":
    "Writes one refund or deposit_out of an entry's whole amount, which sales_moves() names payment_undone or deposit_undone: the two add up to nothing. undo-payment.test.ts and undo-payment-day.test.ts.",
  "platform_private.undo_refusal":
    "Whether an entry may be undone: a reason, no sum in any figure.",
  "platform.undoable_payments":
    "Which of an order's entries can be undone now, each with its own amount. No sum.",
  "platform_private.record_deposit":
    "Writes; asks what is left of the deposit.",
  "platform_private.record_chargeback":
    "Writes; adds up what the payment has left.",
  "platform_private.record_reversal": "Writes.",
  "platform_private.write_off_credit": "Writes.",
  "platform_private.keep_written_off_credit": "Writes.",
  "platform_private.apply_order_credit": "Writes; sum 0 by rule.",
  "platform_private.void_order_charges": "Moves money off voided charges.",
  "platform_private.take_free_parts":
    "Splits what is left of one payment by VAT rate.",

  // Payment books (20270101003760): the routine that brings the ledger level
  // with a payment provider. Every row is written by the cores above, so
  // sales_moves() needs no change. None is read by a report.
  "platform_private.provider_row":
    "Finds the row with a provider's number. No sum.",
  "platform_private.is_reversed": "Whether a row was undone. No sum.",
  "platform_private.level_payment":
    "Finds the payment a hold's money made, by its number. No sum.",
  "platform_private.level_refund":
    "Asks payment_money() and order_charge_money() how much of one payment can go back, as record_refund() judges it.",
  "platform_private.level_dispute":
    "Asks payment_money() what one payment has left, and reads one chargeback's own amount.",
  "platform_private.level_arrivals":
    "Reads the amounts and times of two pages' first payments, for the red line paid_twice. No sum.",
  "platform_private.level_reversal":
    "Reads the amount of the one row it undoes. No sum.",
  "platform_private.level_hold": "Asks deposit_left() what one hold has left.",

  // The payment engine (20270101003950): what a payment page asks for.
  "public.open_payment_page":
    "One order's open amount, paid money and deposit, from order_money_core(). It writes no ledger row.",
  "platform_private.payment_counter_paid_too":
    "Asks payment_money() what one page's payment has over and what the counter took on that order since the page was opened, for the red line paid_twice.",
  "platform_private.payment_page_shown":
    "Whether one page's payment was charged back, or given back in full: adds up that payment's own refunds that stand, for a word on the order page. No figure of it is shown.",

  // Paying when booking (20270101003970).
  "public.booking_page_standing":
    "What one booking's customer has paid: its payments added up, or order_money_core()'s paid and deposit_due, for that customer's own screen. No report.",
  // The payment link (20270101004080): what a link asks for.
  "platform_private.payment_link_amount":
    "One order's open amount and paid money, from order_money_core(): what its link asks for now. In no figure.",
  "platform.payment_link":
    "One order's open amount, total and paid money, for the window that makes a link.",
  "platform.make_payment_link":
    "One order's open amount and paid money, to say how much a new link may ask for. It writes no ledger row.",

  // The card hold (20270101003960): a wish and its key, never money.
  "platform.ask_hold_step":
    "What one hold has left (deposit_left()) and what one order still owes, to refuse more. It writes no ledger row.",
  "platform.record_deposit":
    "Looks whether the deposit staff want to keep is a card hold, to refuse it. No sum.",

  // Order calls: one order's figures, to decide or to answer.
  "platform.swap_rental_unit": "One order's figures before and after.",
  "platform.return_early": "One order's figures, answered.",
  "platform.revert_return":
    "One order: what was paid on the charges it takes back.",
  "platform_private.edit_return":
    "One order: what was paid on the charge it changes.",
  "platform_private.archive_core": "One order: whether it is settled.",
  "platform_private.archive_settled": "One order: whether it is settled.",
};

const NOT_REVIEWED =
  "reads the ledger and is not reviewed: a report adds up sales_moves(); for anything else say here what it adds up";
const unreviewed = (names: string[]) =>
  names.filter((n) => !(n in REVIEWED)).map((n) => `${n} ${NOT_REVIEWED}`);

describe("who adds up the ledger", () => {
  it("is this list, each one reviewed; and none on it is gone", () => {
    const found = sqlValue(READERS).split("\n");
    expect(unreviewed(found)).toEqual([]);
    expect(Object.keys(REVIEWED).filter((n) => !found.includes(n))).toEqual([]);
  });

  it.each([
    ["platform.payments", "select sum(amount) from platform.payments"],
    [
      "payment_money()",
      "select sum(amount) from platform_private.payment_money(null, null)",
    ],
    [
      "order_money_core()",
      "select sum((platform_private.order_money_core(tenant_id, id) ->> 'paid')::bigint) from platform.orders",
    ],
    [
      "deposit_left()",
      "select sum(platform_private.deposit_left(id)) from platform.orders",
    ],
    [
      "payment_allocations",
      "select sum(amount) from platform.payment_allocations",
    ],
    [
      "order_money()",
      "select sum((platform.order_money(tenant_id, id) ->> 'paid')::bigint) from platform.orders",
    ],
    [
      "order_view()",
      "select sum((platform.order_view(tenant_id, id) -> 'money' ->> 'paid')::bigint) from platform.orders",
    ],
    [
      "cash_moves()",
      "select sum(amount) from platform_private.cash_moves(null, null, false, null)",
    ],
  ])("a new function that adds up %s fails it", (_, body) => {
    expect(
      unreviewed(
        after(
          `create function platform.zz_new_total() returns numeric language sql as $$ ${body} $$;`,
          READERS,
        ),
      ),
    ).toEqual([`platform.zz_new_total ${NOT_REVIEWED}`]);
  });

  it("no view reads the ledger", () => {
    expect(
      sqlValue(`
        select count(*) from pg_depend d join pg_rewrite r on r.oid = d.objid
        where d.classid = 'pg_rewrite'::regclass and d.refobjid = 'platform.payments'::regclass;`),
    ).toBe("0");
  });
});

// ------------------------------------------------------------ the pinned rules

/** Every function that holds a money rule, or an order's place or day. */
const PINNED: Record<string, string> = {
  "platform.cash_close_preview(uuid,uuid)": "3206bb627654ca60b4827a587d7c43f5",
  "platform.close_cash(uuid,jsonb)": "5ee7ce5c77114f7fc889e61b4db3cce0",
  "platform_private.apply_order_credit(uuid,uuid)":
    "61ab839f5badaffe78f7dbbef3bab0d2",
  "platform_private.cash_business_date(timestamp with time zone,text)":
    "e43ab8dcac93e275ced6a62ffd554f9b",
  "platform_private.cash_location(uuid,uuid)":
    "7462187fb940958a2b381c7636cc2780",
  "platform_private.cash_moves(uuid,uuid,boolean,timestamp with time zone)":
    "5bf3ce64c2df4a7e6397dc2285414a90",
  "platform_private.customer_order_money(uuid,uuid)":
    "a522ca6a2575aa481022ce40acba93b6",
  "platform_private.deposit_left(uuid)": "157904273097cc40ffd4df7618d780cc",
  // What a charge has open, and which charges are in no figure: money_owed()
  // writes these two again.
  "platform_private.is_flag_only_charge(text,bigint)":
    "a3f03d2e78c0946df080960e9bc5efa2",
  "platform_private.order_charge_money(uuid,uuid)":
    "8226ea26e769f8edaf72020a1ac72277",
  "platform_private.keep_written_off_credit(uuid,uuid)":
    "4e29def432e9e73c4f3ab6a4f9937574",
  "platform_private.order_balance(uuid,uuid)":
    "526c0506129d889af33524bbeb05d52c",
  "platform_private.order_balances(uuid)": "e4d500b94bd05e7372e7bf35bd606911",
  "platform_private.order_money_core(uuid,uuid)":
    "8d4d853d5fe078283545f6cdaab02202",
  "platform_private.payment_money(uuid,uuid)":
    "6353156d2baa5a4fbce479edc6541e6b",
  "platform_private.payment_vat(jsonb)": "f5121d0648b675203ba7d34d11c9ec40",
  "platform_private.record_chargeback(uuid,jsonb)":
    "de3d61945fb65fc639883e185c82fe53",
  "platform_private.record_deposit(uuid,jsonb,boolean)":
    "dea27a0c4d319114520bc48b4e8eaa1d",
  "platform_private.record_payment(uuid,jsonb,boolean,uuid)":
    "c42b4a3faf2fb2ada3bbdf484743dc7b",
  // The refund rule (20270101003210): the same amount in all, on payments
  // chosen by VAT rate, and a last refund's VAT may move by a satang so that
  // an invoice refunded whole comes to 0.00. sales_moves() reads the amount
  // and the VAT each row stores. (3000's own guard names the body before it.)
  "platform_private.record_refund(uuid,jsonb,boolean)":
    "af7c99710b7daeee84ee7fadde85d5ff",
  "platform_private.record_reversal(uuid,jsonb)":
    "53a13b565fdcfee3c6cfdba75063e376",
  "platform_private.void_order_charges(uuid,uuid)":
    "293493d5262d6d062424e3b3dc8375a9",
  "platform_private.write_off_credit(uuid,uuid,text,boolean)":
    "267b78191f58520149d94be29ed2fa68",
  "platform_private.charge_split(uuid,bigint)":
    "78f222836ef1a0f9e25a1b59abdf2293",
  "platform_private.deposit_needs_tax_invoice(uuid,text)":
    "876efd08b789662188de13ccf1721536",
  "platform_private.negate_groups(jsonb)": "d1387354fd0edfe6d957cc109d757b93",
  "platform_private.payment_free_parts(uuid)":
    "18c12e3a7ea8053f56d78e1568a2f5e3",
  "platform_private.take_free_parts(uuid,bigint)":
    "54b9b33be654eebcdddefa1f7e26baaf",
};

const FINGERPRINTS = `
  select p.oid::regprocedure::text || ' ' || md5(p.prosrc) from pg_proc p
  where p.oid = any (array[${Object.keys(PINNED)
    .map((n) => `to_regprocedure('${n}')`)
    .join(", ")}]::oid[]);`;

/** What is not as it was reviewed, in the words the reader needs. */
function changed(lines: string[]): string[] {
  const now = new Map(
    lines.map((line) => {
      const cut = line.lastIndexOf(" ");
      return [line.slice(0, cut), line.slice(cut + 1)];
    }),
  );
  return Object.entries(PINNED)
    .filter(([name, md5]) => now.get(name) !== md5)
    .map(
      ([name]) =>
        `${name} is ${now.has(name) ? `another text (md5 ${now.get(name)})` : "gone"}: check sales_moves()`,
    );
}

/** What a ledger row may be: each check of the table, by the md5 of its text. */
const CHECKS: Record<string, string> = {
  payments_amount_check: "9df63ccf21ac06a68877d7847b1a14db",
  payments_capture_kind_check: "f83a03741a1535524f16c059bb477335",
  // The deposit rule (20270101003740): how much of what was asked a deposit
  // entry covered, only on a deposit entry's row. No money that moved: a
  // report's plus and minus are the row's amount, as before.
  payments_deposit_covers_check: "9e3e07113d9c3cdb261e0338f26a7730",
  payments_deposit_method_check: "1b443db1431d985711ec0597f2ede131",
  payments_deposit_source_kind_check: "72d193730215444e06b203018b8a261a",
  // Papers 1.R: what a refund's invoice had left, only on a refund's row; a
  // note beside the amount and the VAT, which sales_moves() reads from the
  // row itself.
  payments_invoice_left_check: "5df955be142d220d21c1a1eab2c3b691",
  payments_kind_check: "c229b4471ff055c965cea48886d09dac",
  payments_method_check: "07dfe70c873ee5c918b7658e8b147e54",
  payments_method_kind_check: "6b2301cbf9684276f56a1c41dd397d3a",
  payments_note_check: "42600143f81d8f51320e95cedd9ff303",
  payments_provider_check: "70dd5eac3323e8648cb7c652db001916",
  payments_provider_pair_check: "20414079d9e2bdda3df4536aa364188a",
  payments_provider_ref_check: "adbfb1f20f0784462f3d2d61129a6377",
  payments_rate_groups_check: "240aea255d53f8f5b83046256f8156fa",
  payments_receipt_ref_check: "c3c9391a90f2cbf8cdb85beea0c6071e",
  payments_recorded_by_check: "4d1310870ea01c3a566ec3b0cbf991ab",
  payments_refunds_kind_check: "8a40ce718ed13c0d60a505eef28503ef",
  payments_reverses_kind_check: "4a659b515c4e217471e5371b436600e1",
  payments_source_check: "29559ecf91a4f066c8b8f2378672f6eb",
  // Credit card (20270101003700): no deposit row by the bank's terminal. A
  // payment or refund by it moves money as any other way does.
  payments_terminal_check: "67fbab16b62fb45a10d2872e6431491d",
  // The mark "typed wrong", only on a refund's or a deposit_out's row, which
  // counts as any other does. undo_payment() (20270101004090) writes it.
  payments_typed_wrong_check: "79c12593921548b463a14aa71afe600d",
};

function changedChecks(lines: string[]): string[] {
  const now = new Map(lines.map((l) => l.split(" ") as [string, string]));
  return [...new Set([...Object.keys(CHECKS), ...now.keys()])]
    .filter((name) => now.get(name) !== CHECKS[name])
    .sort()
    .map(
      (name) =>
        `${name} of platform.payments is ${!now.has(name) ? "gone" : CHECKS[name] ? "another text" : "new"}: check sales_moves()`,
    );
}

describe("the rules sales_moves() repeats", () => {
  it("are the texts it was written from; if this fails, check sales_moves()", () => {
    expect(changed(sqlValue(FINGERPRINTS).split("\n"))).toEqual([]);
  });

  it("a check of platform.payments that is changed, new or gone: check sales_moves()", () => {
    const checks = `
      select conname || ' ' || md5(pg_get_constraintdef(oid)) from pg_constraint
      where conrelid = 'platform.payments'::regclass and contype = 'c';`;
    expect(changedChecks(sqlValue(checks).split("\n"))).toEqual([]);
    expect(
      changedChecks(
        after(
          `alter table platform.payments drop constraint payments_amount_check;
           alter table platform.payments drop constraint payments_method_check;
           alter table platform.payments add constraint payments_method_check check (method <> 'cheque') not valid;
           alter table platform.payments add constraint payments_zz_check check (amount < 5) not valid;`,
          checks,
        ),
      ),
    ).toEqual([
      "payments_amount_check of platform.payments is gone: check sales_moves()",
      "payments_method_check of platform.payments is another text: check sales_moves()",
      "payments_zz_check of platform.payments is new: check sales_moves()",
    ]);
  });

  it("no second function of one of these names is outside the pins", () => {
    const names = [
      ...new Set(Object.keys(PINNED).map((n) => n.slice(0, n.indexOf("(")))),
    ];
    expect(
      sqlValue(`
        select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname || '.' || p.proname in (${names.map((n) => `'${n}'`).join(", ")});`)
        .split("\n")
        .sort(),
    ).toEqual(Object.keys(PINNED).sort());
  });

  it("a changed rule, and one that is gone, each fail with 'check sales_moves()'", () => {
    const lines = after(
      `create or replace function platform_private.cash_business_date(p_at timestamptz, p_zone text)
         returns date language sql stable set search_path to '' as $$ select (p_at at time zone 'UTC')::date $$;
       alter function platform_private.deposit_left(uuid) rename to zz_gone;`,
      // As it runs in a deploy: a fresh look at every name.
      FINGERPRINTS,
    );
    expect(changed(lines)).toEqual([
      expect.stringMatching(
        /^platform_private\.cash_business_date\(.*\) is another text \(md5 [0-9a-f]{32}\): check sales_moves\(\)$/,
      ),
      "platform_private.deposit_left(uuid) is gone: check sales_moves()",
    ]);
  });
});

// ------------------------------------------------------------ every kind and pair

const SALES_MOVES = sqlValue(
  "select regexp_replace(prosrc, '--[^\\n]*', '', 'g') from pg_proc where oid = to_regprocedure('platform_private.sales_moves(uuid,date,date,uuid)');",
);
/** The kinds a `case <what>` names, the nth such case of the function. */
const casesOn = (what: string) =>
  [
    ...SALES_MOVES.matchAll(
      new RegExp(`case ${what}\\s([\\s\\S]*?)\\selse\\s`, "g"),
    ),
  ].map((m) => m[1]);
const quoted = (text: string) =>
  [...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
const KINDS =
  "select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'platform.payments'::regclass and conname = 'payments_kind_check';";
/** Kinds named in no `when` of the row's own kind. */
const unnamed = (constraint: string) =>
  quoted(constraint).filter(
    (kind) =>
      !new RegExp(`when '${kind}' then`).test(
        SALES_MOVES.split("case d.kind")[1],
      ),
  );

describe("which rows are judged at all", () => {
  it("the days and the place are judged in the one step before the rule, between two fences, so no plan can bring another row to it", () => {
    // Postgres moves no condition and no column across an "offset 0". The
    // place is judged inside the first, the days between the two, and the
    // rule (named) reads what comes out of the second.
    const days = /\bdays as \(([\s\S]*?)\n {2}\),/.exec(SALES_MOVES);
    const [first, second, rest] = days![1].split(/\boffset 0\b\s*/);
    expect(first).toMatch(/w\.location_id = p_location_id/);
    expect(first).not.toMatch(/sales_unknown/);
    expect(second.trim()).toMatch(
      /^\) x\s+where x\.day between p_from and p_to$/,
    );
    expect(rest).toBe("");
    expect(SALES_MOVES.split("named as (")[1]).toMatch(
      /^[\s\S]*?\n {4}from days d\n/,
    );
    // And nowhere after it.
    expect(SALES_MOVES.split("named as (")[1]).not.toMatch(
      /p_from|p_to|p_location_id/,
    );
  });
});

describe("every kind of ledger row is decided", () => {
  it("each kind payments_kind_check allows is named in sales_moves()", () => {
    const constraint = sqlValue(KINDS);
    expect(quoted(constraint)).toHaveLength(12);
    expect(unnamed(constraint)).toEqual([]);
  });

  it("a new kind fails it", () => {
    const [constraint] = after(
      `alter table platform.payments drop constraint payments_kind_check;
       alter table platform.payments add constraint payments_kind_check
         check (kind in ('payment', 'tip')) not valid;`,
      KINDS,
    );
    expect(unnamed(constraint)).toEqual(["tip"]);
  });

  it("each kind a reversal may name is decided: the three of record_reversal(), and the write-off keep_written_off_credit() reverses", () => {
    const body = (name: string) =>
      sqlValue(
        `select prosrc from pg_proc where oid = to_regprocedure('${name}');`,
      );
    const target = /p\.kind in \(([^)]*)\)/.exec(
      body("platform_private.record_reversal(uuid,jsonb)"),
    )![1];
    const written = [
      ...quoted(target),
      ...quoted(
        /and p\.kind = ('[a-z_]+')/.exec(
          body("platform_private.keep_written_off_credit(uuid,uuid)"),
        )![1],
      ),
    ].sort();
    expect(written).toEqual([
      "chargeback",
      "credit_write_off",
      "deposit_out",
      "refund",
    ]);
    const reversals = casesOn("d\\.about").find((text) =>
      text.includes("refund_returned"),
    )!;
    expect(
      [...reversals.matchAll(/when '([a-z_]+)'/g)].map((m) => m[1]).sort(),
    ).toEqual(written);
  });

  it("only these functions write a reversal or any other ledger row: a new writer may bring a new pair", () => {
    expect(
      sqlValue(`
        select string_agg(distinct p.pronamespace::regnamespace || '.' || p.proname, ' ' order by p.pronamespace::regnamespace || '.' || p.proname)
        from pg_proc p
        where regexp_replace(p.prosrc, '--[^\\n]*', '', 'g') ~* 'insert into platform\\.payments\\M';`).split(
        " ",
      ),
    ).toEqual([
      // A refund in one step (20270101003750): credit_applied rows only.
      "platform.refund_order",
      // A payment or deposit typed wrong (20270101004090): refund, deposit_out.
      "platform.undo_payment",
      ...[
        "apply_order_credit",
        "keep_written_off_credit",
        "record_chargeback",
        "record_deposit",
        "record_payment",
        "record_refund",
        "record_reversal",
        // A restore (20270101004040): the reversal of a credit_write_off, a
        // pair keep_written_off_credit() writes already.
        "restore_money",
        "write_off_credit",
      ].map((n) => `platform_private.${n}`),
    ]);
  });

  it("every line a row can be given is in the table of signs, or is 'nothing'", () => {
    const table = /join \(values([\s\S]*?)\) as r\(/.exec(SALES_MOVES)![1];
    const signed = [...table.matchAll(/\('([a-z_]+)'/g)].map((m) => m[1]);
    const given = [
      ...new Set(
        [
          ...SALES_MOVES.split("case d.kind")[1].matchAll(/(?:then|else) '([a-z_]+)'/g),
        ].map((m) => m[1]),
      ),
    ];
    expect(signed).toHaveLength(16);
    expect(given.sort()).toEqual([...signed, "nothing"].sort());
  });
});
