/**
 * Version 1: seven templates for nine kinds (the deposit's two slips share
 * one, and so do the invoice and the order summary). **Never changed once a
 * real paper was issued with it**: a change of layout or words is version 2,
 * beside this one.
 */
import type { Paper } from "../../content";
import { PaperContentError } from "../../errors";
import { formatDate, formatShortDate } from "../../format";
import { FEW_LINES, MARGIN, SOFT, WIDTH } from "../../sheet";
import type { TemplateSet } from "../index";
import { titles, words, type Label } from "./labels";
import {
  buyer,
  chargeTitle,
  corrects,
  detail,
  figures,
  head,
  howToPayLines,
  money,
  notice,
  payment,
  say,
  table,
  times,
  totalFigure,
  vatFigures,
  type Figure,
  type Job,
} from "./parts";

/** A line to fill in by hand. */
const BY_HAND = "........................................................";

/** The figures and how the money moved: never on two pages. */
function settled(job: Job, by: Label, rows: Figure[], more?: () => void) {
  job.sheet.keep(() => {
    figures(job, rows);
    payment(job, by);
    more?.();
  });
}

function taxInvoice(job: Job) {
  head(job);
  buyer(job);
  table(job, { rates: true });
  settled(job, words.paidBy, [
    ...vatFigures(job.paper),
    totalFigure(job.paper, words.total),
  ]);
}

/** A rate of 0% is told apart from "no VAT"; without either, no column. */
const showsRates = (paper: Paper) =>
  paper.content.rate_groups.some((g) => g.rate_bp !== null);

function receipt(job: Job) {
  head(job);
  buyer(job);
  table(job, { rates: showsRates(job.paper) });
  settled(job, words.paidBy, [totalFigure(job.paper, words.total)]);
}

function creditNote(job: Job) {
  const { paper } = job;
  head(job);
  buyer(job);
  corrects(job);
  table(job, { rates: true });
  const values = paper.content.corrects?.figures;
  settled(job, words.returnedBy, [
    ...(values
      ? [
          {
            label: say(paper, words.originalValue),
            amount: money(paper, values.original),
          },
          {
            label: say(paper, words.rightValue),
            amount: money(paper, values.right),
          },
          {
            label: say(paper, words.difference),
            amount: money(paper, values.difference),
          },
        ]
      : []),
    // "Before VAT" would say the difference a second time.
    ...vatFigures(paper).slice(1),
    totalFigure(paper, words.totalReturned),
  ]);
}

function refundReceipt(job: Job) {
  head(job);
  buyer(job);
  corrects(job);
  table(job, { rates: showsRates(job.paper) });
  settled(job, words.returnedBy, [totalFigure(job.paper, words.totalReturned)]);
}

function depositSlip(job: Job) {
  const { paper } = job;
  const { deposit_slip_numbers, deposit_held_after, deposit_return } =
    paper.content;
  const taken = paper.kind === "deposit_slip";
  head(job);
  notice(job, words.notASale);
  buyer(job);
  if (deposit_slip_numbers) {
    const several = deposit_slip_numbers.length > 1;
    detail(
      job,
      say(paper, words.depositSlip),
      deposit_slip_numbers
        .map(({ number, amount }) =>
          several
            ? `${number}  ·  ${money(paper, amount ?? 0)} ${paper.currency}`
            : number,
        )
        .join("\n"),
      true,
    );
    job.sheet.gap(8);
  }
  table(job, { rates: false });
  // Where the deposit went: taken, less kept, less returned before, is this.
  const amount = (label: string, value: number) => ({
    label,
    amount: money(paper, value),
  });
  settled(
    job,
    taken ? words.paidBy : words.returnedBy,
    [
      ...(deposit_return
        ? [
            amount(say(paper, words.depositTaken), deposit_return.taken),
            ...deposit_return.kept.map((kept) =>
              amount(
                kept.charge === null
                  ? say(paper, words.movedToCredit)
                  : `${say(paper, words.keptFor)}: ${chargeTitle(paper, kept)}`,
                kept.amount,
              ),
            ),
            ...(deposit_return.returned_earlier > 0
              ? [
                  amount(
                    say(paper, words.returnedEarlier),
                    deposit_return.returned_earlier,
                  ),
                ]
              : []),
          ]
        : []),
      totalFigure(paper, taken ? words.total : words.totalReturned),
    ],
    () => {
      if (deposit_held_after !== null)
        detail(
          job,
          say(paper, words.stillHeld),
          `${money(paper, deposit_held_after)} ${paper.currency}`,
        );
    },
  );
}

/**
 * A bill or an order summary: no tax paper, and it must not look like one.
 * So it never says "tax invoice" or "receipt", not even that it is none, and
 * works out no VAT: no rate at a line, no sum before VAT, no VAT figure.
 * Only the amounts' heading says that the VAT is in them.
 */
function invoice(job: Job) {
  const { paper, sheet } = job;
  const { content } = paper;
  head(job);
  notice(job, paper.kind === "invoice" ? words.aBill : words.anOverview);
  buyer(job);
  const bill = content.bill!;
  table(job, { rates: false, withVat: showsRates(paper) });
  const howToPay = howToPayLines(sheet, content.seller.how_to_pay ?? "");
  if (howToPay.length > FEW_LINES)
    throw new PaperContentError([
      "content.seller.how_to_pay: more than three lines",
    ]);
  const amounts = [
    {
      label: say(paper, words.orderTotal),
      amount: money(paper, bill.order_total),
    },
    { label: say(paper, words.paid), amount: money(paper, bill.paid) },
    ...(bill.credit > 0
      ? [
          {
            label: say(paper, words.credit),
            amount: `${money(paper, bill.credit)} ${paper.currency}`,
          },
        ]
      : []),
    {
      label: say(paper, words.due),
      amount: `${money(paper, bill.due)} ${paper.currency}`,
      bold: true,
    },
  ];
  // What is owed, by when and how to pay it: never on two pages.
  sheet.keep(() => {
    figures(job, amounts);
    if (bill.due_on)
      detail(
        job,
        say(paper, words.dueOn),
        formatDate(bill.due_on, content.language),
        true,
      );
    if (howToPay.length > 0)
      detail(job, say(paper, words.howToPay), howToPay.join("\n"));
    if (bill.due_on || howToPay.length > 0) sheet.gap(8);
    const { deposit } = bill;
    if (!deposit) return;
    sheet.text(say(paper, words.depositApart), { size: 9.5, bold: true });
    for (const [label, amount] of [
      [words.depositToPay, deposit.due],
      [words.stillHeld, deposit.held],
    ] as const)
      if (amount > 0)
        detail(
          job,
          say(paper, label),
          `${money(paper, amount)} ${paper.currency}`,
        );
    sheet.gap(8);
  });
  if (bill.papers.length === 0) return;
  const rows = bill.papers.map(
    (p) => () =>
      sheet.row([
        { text: p.number, x: MARGIN, width: 150 },
        {
          text: formatShortDate(p.date, content.language),
          x: MARGIN + 160,
          width: 150,
        },
        {
          text: money(paper, p.total),
          x: MARGIN + WIDTH - 125,
          width: 125,
          align: "right",
        },
      ]),
  );
  // Its name never stands alone at a page's end.
  sheet.keep(() => {
    sheet.text(say(paper, words.papersIssued), { size: 9, color: SOFT });
    rows[0]!();
  });
  for (const row of rows.slice(1)) row();
}

function agreement(job: Job & { passportNumber: string | null }) {
  const { paper, sheet, passportNumber } = job;
  const { content } = paper;
  const { buyer: who, language } = content;
  const terms = content.agreement!;
  const show = (label: Parameters<typeof say>[1], value: string | null) =>
    detail(job, say(paper, label), value ?? BY_HAND);
  head(job);

  detail(job, say(paper, words.renter), who.name ?? BY_HAND, true);
  show(words.nationality, who.nationality);
  show(words.address, who.address);
  show(words.passport, passportNumber);
  // We store neither the licence's number nor its dates.
  show(words.licence, null);
  sheet.gap(6);
  sheet.rule();

  for (const v of terms.vehicles) {
    const at = (when: string, place: string | null) =>
      [times(paper, [when], " / "), place].filter(Boolean).join("  ·  ");
    sheet.keep(() => {
      detail(job, say(paper, words.vehicle), v.name, true);
      show(words.plate, v.plate);
      show(words.frame, v.frame_number);
      show(words.pickup, at(v.starts, v.pickup_place));
      show(words.return, at(v.ends, v.return_place));
      const odometer =
        v.odometer &&
        `${String(v.odometer.value).replace(/\B(?=(\d{3})+$)/g, ",")} ${v.odometer.unit}`;
      show(words.odometer, odometer);
      show(words.fuel, v.fuel_eighths === null ? null : `${v.fuel_eighths}/8`);
      show(words.damage, v.damage.length > 0 ? v.damage.join("\n") : null);
    });
    sheet.gap(4);
    sheet.rule();
  }
  detail(
    job,
    say(paper, words.price),
    `${money(paper, paper.total)} ${paper.currency}`,
    true,
  );
  detail(
    job,
    say(paper, words.deposit),
    `${money(paper, terms.deposit)} ${paper.currency}`,
    true,
  );
  sheet.gap(10);

  const paragraphs = terms.terms.split(/\n{2,}/).map((paragraph) => () => {
    sheet.text(paragraph, { size: 9.5 });
    sheet.gap(4);
  });
  // The heading and the first paragraph, or its first lines.
  sheet.need(80);
  sheet.keep(() => {
    sheet.text(say(paper, words.terms), { bold: true, size: 11 });
    paragraphs[0]!();
  });
  for (const paragraph of paragraphs.slice(1)) paragraph();

  // The signatures stay together with what is signed: which agreement, of
  // which day, which version of the words, and who. Room to sign above.
  sheet.keep(() => {
    sheet.gap(10);
    sheet.rule();
    sheet.text(
      [
        say(paper, titles.agreement),
        `${say(paper, words.order)} #${content.order.number}`,
        formatDate(paper.date, language),
        `${say(paper, words.termsVersion)} ${terms.terms_version}`,
      ].join("  ·  "),
      { size: 9, bold: true },
    );
    sheet.gap(46);
    const half = WIDTH / 2 - 15;
    const sign = (role: string, name: string) =>
      `${"_".repeat(34)}\n${say(paper, words.signature)}: ${role}\n${name}`;
    sheet.row([
      {
        text: sign(say(paper, words.renter), who.name ?? BY_HAND),
        x: MARGIN,
        width: half,
        size: 9,
      },
      {
        text: sign(say(paper, words.shop), content.seller.legal_name),
        x: MARGIN + half + 30,
        width: half,
        size: 9,
      },
    ]);
  });
}

export const v1: TemplateSet = {
  tax_invoice: taxInvoice,
  receipt,
  credit_note: creditNote,
  refund_receipt: refundReceipt,
  deposit_slip: depositSlip,
  deposit_return_slip: depositSlip,
  invoice,
  order_summary: invoice,
  agreement,
};
