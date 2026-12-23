/**
 * Version 1: seven templates for nine kinds (the deposit's two slips share
 * one, and so do the invoice and the order summary). **Never changed once a
 * real paper was issued with it**: a change of layout or words is version 2,
 * beside this one.
 */
import type { Paper } from "../../content";
import { formatShortDate, formatTime } from "../../format";
import { MARGIN, SOFT, WIDTH } from "../../sheet";
import type { TemplateSet } from "../index";
import { words } from "./labels";
import {
  buyer,
  corrects,
  detail,
  figures,
  head,
  money,
  notice,
  payment,
  say,
  table,
  totalFigure,
  vatFigures,
  type Job,
} from "./parts";

/** A line to fill in by hand. */
const BY_HAND = "........................................................";

function taxInvoice(job: Job) {
  head(job);
  buyer(job);
  table(job, { rates: true });
  figures(job, [...vatFigures(job.paper), totalFigure(job.paper, words.total)]);
  payment(job, words.paidBy);
}

/** A rate of 0% is told apart from "no VAT"; without either, no column. */
const showsRates = (paper: Paper) =>
  paper.content.rate_groups.some((g) => g.rate_bp !== null);

function receipt(job: Job) {
  head(job);
  buyer(job);
  table(job, { rates: showsRates(job.paper) });
  figures(job, [totalFigure(job.paper, words.total)]);
  payment(job, words.paidBy);
}

function creditNote(job: Job) {
  const { paper } = job;
  head(job);
  buyer(job);
  corrects(job);
  table(job, { rates: true });
  const values = paper.content.corrects?.figures;
  figures(job, [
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
  payment(job, words.returnedBy);
}

function refundReceipt(job: Job) {
  head(job);
  buyer(job);
  corrects(job);
  table(job, { rates: showsRates(job.paper) });
  figures(job, [totalFigure(job.paper, words.totalReturned)]);
  payment(job, words.returnedBy);
}

function depositSlip(job: Job) {
  const { paper } = job;
  const { deposit_slip_number, deposit_held_after } = paper.content;
  const taken = paper.kind === "deposit_slip";
  head(job);
  notice(job, words.notASale);
  buyer(job);
  if (deposit_slip_number) {
    detail(job, say(paper, words.depositSlip), deposit_slip_number, true);
    job.sheet.gap(8);
  }
  table(job, { rates: false });
  figures(job, [totalFigure(paper, taken ? words.total : words.totalReturned)]);
  payment(job, taken ? words.paidBy : words.returnedBy);
  if (deposit_held_after !== null)
    detail(
      job,
      say(paper, words.stillHeld),
      `${money(paper, deposit_held_after)} ${paper.currency}`,
    );
}

function invoice(job: Job) {
  const { paper, sheet } = job;
  const { content } = paper;
  head(job);
  notice(job, words.notAReceipt);
  buyer(job);
  table(job, { rates: showsRates(paper) });
  const bill = content.bill!;
  const taxed = showsRates(paper);
  figures(job, [
    ...(taxed ? vatFigures(paper) : []),
    {
      label: say(paper, words.orderTotal),
      amount: money(paper, bill.order_total),
    },
    { label: say(paper, words.paid), amount: money(paper, bill.paid) },
    {
      label: say(paper, words.due),
      amount: `${money(paper, bill.due)} ${paper.currency}`,
      bold: true,
    },
  ]);
  if (bill.papers.length === 0) return;
  sheet.text(say(paper, words.papersIssued), { size: 9, color: SOFT });
  for (const p of bill.papers)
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
    ]);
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
      [formatTime(when, language), place].filter(Boolean).join("  ·  ");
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

  sheet.text(say(paper, words.terms), { bold: true, size: 11 });
  for (const paragraph of terms.terms.split(/\n{2,}/)) {
    sheet.text(paragraph, { size: 9.5 });
    sheet.gap(4);
  }

  // Both signatures stay together, with room to sign above the lines.
  sheet.keep(() => {
    sheet.gap(46);
    const half = WIDTH / 2 - 15;
    const sign = (who: string) =>
      `${"_".repeat(34)}\n${say(paper, words.signature)}: ${who}`;
    sheet.row([
      { text: sign(say(paper, words.renter)), x: MARGIN, width: half, size: 9 },
      {
        text: sign(say(paper, words.shop)),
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
