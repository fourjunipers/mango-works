/** The parts version 1's papers are put together from. */
import type { Branch, Paper, PaperLine } from "../../content";
import {
  formatAmount,
  formatDate,
  formatRate,
  formatShortDate,
  formatTime,
} from "../../format";
import { MARGIN, SOFT, WIDTH, type Sheet } from "../../sheet";
import {
  charges,
  lineKinds,
  methods,
  reasons,
  titles,
  words,
  type Label,
} from "./labels";

export type Job = { sheet: Sheet; paper: Paper; copy: boolean };

/** Thai with English beside it, or English alone. */
export const say = (paper: Paper, [th, en]: Label, between = " / ") =>
  paper.content.language === "th" ? `${th}${between}${en}` : en;
/** "−500.00" for a credit line of an order's paper. */
export const money = (paper: Paper, minor: number) =>
  (minor < 0 ? "−" : "") +
  formatAmount(Math.abs(minor), paper.currency_exponent);
const withCurrency = (paper: Paper, minor: number) =>
  `${money(paper, minor)} ${paper.currency}`;

const RIGHT = 215;
const LEFT = WIDTH - RIGHT - 15;
const RIGHT_X = MARGIN + WIDTH - RIGHT;
const SMALL = { size: 9 } as const;

function branch(paper: Paper, at: Branch | null) {
  if (!at) return null;
  return at.type === "head_office"
    ? say(paper, words.headOffice)
    : `${say(paper, words.branch)} ${at.number}`;
}

/**
 * What a customer must keep to, in English under or beside the Thai: a
 * tourist signs for "27 Dec 2026", not for "27 ธ.ค. 2569".
 */
export const times = (paper: Paper, at: string[], between: string) =>
  (paper.content.language === "th" ? (["th", "en"] as const) : ["en" as const])
    .map((language) => at.map((t) => formatTime(t, language)).join(" – "))
    .join(between);

/** Title, number and seller: in full on the first page, short on the next. */
export function head({ sheet, paper, copy }: Job) {
  const { content } = paper;
  const { seller } = content;
  const [th, en] = titles[paper.kind];
  const title = content.language === "th" ? th : en;
  const copyWord = (at: { x: number; width: number }) => {
    if (copy)
      sheet.text(say(paper, words.copy), {
        ...at,
        size: 12,
        bold: true,
        color: "#C00000",
      });
  };
  const number = paper.number
    ? `${say(paper, words.number)} ${paper.number}`
    : `${say(paper, words.order)} #${content.order.number}`;
  const short = () => {
    copyWord({ x: RIGHT_X, width: RIGHT });
    sheet.row([
      { text: title, x: MARGIN, width: LEFT, size: 11, bold: true },
      { text: number, x: RIGHT_X, width: RIGHT, size: 10, bold: true },
    ]);
    sheet.text(seller.legal_name, { size: 8.5, color: SOFT });
    sheet.rule();
    sheet.gap(4);
  };
  const full = () => {
    const right = () => {
      const at = { x: RIGHT_X, width: RIGHT };
      copyWord(at);
      sheet.text(number, { ...at, bold: true });
      sheet.text(
        `${say(paper, words.date)} ${formatDate(paper.date, content.language)}`,
        { ...at, ...SMALL },
      );
      if (paper.number)
        sheet.text(`${say(paper, words.order)} #${content.order.number}`, {
          ...at,
          ...SMALL,
        });
      if (content.order.place)
        sheet.text(content.order.place, { ...at, ...SMALL, color: SOFT });
      if (paper.replaces)
        sheet.text(`${say(paper, words.replaces)} ${paper.replaces}`, {
          ...at,
          ...SMALL,
        });
    };
    const left = () => {
      const at = { x: MARGIN, width: LEFT };
      sheet.text(title, { ...at, size: 17, bold: true });
      if (content.language === "th")
        sheet.text(en, { ...at, size: 11, color: SOFT });
      sheet.gap(8);
      sheet.text(seller.legal_name, { ...at, size: 11, bold: true });
      if (seller.trade_name) sheet.text(seller.trade_name, { ...at, ...SMALL });
      sheet.text(seller.address, { ...at, ...SMALL });
      if (seller.tax_id)
        sheet.text(`${say(paper, words.taxId)} ${seller.tax_id}`, {
          ...at,
          ...SMALL,
        });
      const office = branch(paper, seller.branch);
      if (office) sheet.text(office, { ...at, ...SMALL });
      const reach = [
        seller.phone && `${say(paper, words.phone)} ${seller.phone}`,
        seller.email,
      ];
      if (reach.some(Boolean))
        sheet.text(reach.filter(Boolean).join("  ·  "), { ...at, ...SMALL });
    };
    sheet.beside(right, left);
    sheet.gap(6);
    sheet.rule();
    sheet.gap(4);
  };
  sheet.repeat(full, short);
}

const VALUE = { x: MARGIN + 185, width: WIDTH - 185, size: 10 } as const;

/** "How to pay" as detail() prints it, without blank lines. */
export const howToPayLines = (sheet: Sheet, text: string) =>
  sheet.filledLines(text, VALUE.width, VALUE);

/** One line of a detail: its name, then what it is. */
export function detail(
  { sheet }: Job,
  label: string,
  value: string,
  bold = false,
) {
  sheet.row([
    { text: label, x: MARGIN, width: 175, size: 9, color: SOFT },
    { text: value, ...VALUE, bold },
  ]);
}

export function buyer(job: Job) {
  const { paper, sheet } = job;
  const who = paper.content.buyer;
  detail(
    job,
    say(paper, words.customer),
    who.name ?? say(paper, words.walkIn),
    true,
  );
  if (who.address) detail(job, say(paper, words.address), who.address);
  if (who.tax_id)
    detail(
      job,
      say(paper, words.taxId),
      [who.tax_id, branch(paper, who.branch)].filter(Boolean).join("  ·  "),
    );
  else if (who.branch)
    detail(
      job,
      say(paper, words.office),
      who.branch.type === "branch"
        ? who.branch.number
        : say(paper, words.headOffice),
    );
  sheet.gap(8);
}

const rateText = (paper: Paper, bp: number | null) =>
  bp === null ? say(paper, words.noVat) : formatRate(bp);

/** "Damage: left mirror broken". */
export function chargeTitle(
  paper: Paper,
  { charge, title }: Pick<PaperLine, "charge" | "title">,
) {
  const sort = charge && charges[charge];
  return (
    [sort && say(paper, sort), title].filter(Boolean).join(": ") ||
    say(paper, words.item)
  );
}

function lineTitle(paper: Paper, line: PaperLine) {
  if (line.kind !== "charge") return say(paper, lineKinds[line.kind]);
  return (
    chargeTitle(paper, line) + (line.quantity ? ` × ${line.quantity}` : "")
  );
}

function lineDetails(paper: Paper, line: PaperLine) {
  const { prices_include_vat } = paper.content;
  const between =
    line.starts && line.ends
      ? times(paper, [line.starts, line.ends], "\n")
      : null;
  const list = say(
    paper,
    prices_include_vat ? words.listPrice : words.listPriceBeforeVat,
  );
  const price = [
    line.list_price !== null && `${list} ${money(paper, line.list_price)}`,
    line.discount !== null &&
      `${say(paper, words.discount)} −${money(paper, line.discount)}`,
  ].filter(Boolean);
  return [
    [line.plate, between].filter(Boolean).join("  ·  "),
    price.join("  ·  "),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The lines, with the columns' names again on each page they go on to. */
export function table(
  { sheet, paper }: Job,
  { rates, withVat = rates }: { rates: boolean; withVat?: boolean },
) {
  const amount = withVat ? words.amountWithVat : words.amount;
  const vatWidth = rates ? 75 : 0;
  const amountWidth = 120;
  const titleX = MARGIN + 24;
  const titleWidth = WIDTH - 24 - vatWidth - amountWidth - 10;
  const vatX = titleX + titleWidth;
  const amountX = MARGIN + WIDTH - amountWidth;
  const heading = () => {
    const style = { size: 8.5, bold: true } as const;
    sheet.row([
      { text: "#", x: MARGIN, width: 20, ...style },
      { text: say(paper, words.item), x: titleX, width: titleWidth, ...style },
      ...(rates
        ? [
            {
              text: say(paper, words.vat),
              x: vatX,
              width: vatWidth,
              align: "right" as const,
              ...style,
            },
          ]
        : []),
      {
        text: `${say(paper, amount, "\n")} (${paper.currency})`,
        x: amountX,
        width: amountWidth,
        align: "right",
        ...style,
      },
    ]);
    sheet.rule();
  };
  const rows = paper.content.lines.map((line, index) => {
    const title = lineTitle(paper, line);
    const details = lineDetails(paper, line);
    return () => {
      sheet.row([
        { text: String(index + 1), x: MARGIN, width: 20, size: 9, color: SOFT },
        { text: title, x: titleX, width: titleWidth },
        ...(rates
          ? [
              {
                text: line.rates.map((r) => rateText(paper, r)).join("\n"),
                x: vatX,
                width: vatWidth,
                align: "right" as const,
                size: 9,
              },
            ]
          : []),
        {
          text: money(paper, line.amount),
          x: amountX,
          width: amountWidth,
          align: "right",
        },
      ]);
      if (details)
        sheet.text(details, {
          x: titleX,
          width: titleWidth,
          size: 8.5,
          color: SOFT,
        });
      sheet.gap(4);
    };
  });
  const columns = sheet.repeatAlso(heading, rows[0] ?? (() => {}));
  for (const row of rows) sheet.keep(row);
  columns.stop();
  sheet.rule();
}

export type Figure = { label: string; amount: string; bold?: boolean };

/** Figures under each other at the right, never parted by a page's end. */
export function figures({ sheet }: Job, rows: Figure[]) {
  sheet.keep(() => {
    for (const row of rows) {
      if (row.bold) sheet.gap(4);
      sheet.row([
        {
          text: row.label,
          x: MARGIN + 170,
          width: WIDTH - 170 - 130,
          align: "right",
          size: row.bold ? 11 : 9.5,
          bold: row.bold,
        },
        {
          text: row.amount,
          x: MARGIN + WIDTH - 125,
          width: 125,
          align: "right",
          size: row.bold ? 11 : 9.5,
          bold: row.bold,
        },
      ]);
    }
  });
  sheet.gap(8);
}

/** Before VAT, VAT for each rate, and what has none. */
export function vatFigures(paper: Paper): Figure[] {
  const groups = paper.content.rate_groups;
  const net = groups.reduce((sum, g) => sum + g.net, 0);
  const without = groups.find((g) => g.rate_bp === null);
  return [
    { label: say(paper, words.beforeVat), amount: money(paper, net) },
    ...(without && groups.length > 1
      ? [
          {
            label: say(paper, words.withoutVat),
            amount: money(paper, without.gross),
          },
        ]
      : []),
    ...groups
      .filter((g) => g.rate_bp !== null)
      .map((g) => ({
        label: `${say(paper, words.vatAt)} ${formatRate(g.rate_bp!)}`,
        amount: money(paper, g.vat),
      })),
  ];
}

export const totalFigure = (paper: Paper, label: Label): Figure => ({
  label: say(paper, label),
  amount: withCurrency(paper, paper.total),
  bold: true,
});

export function payment(job: Job, label: Label) {
  const { paper } = job;
  const paid = paper.content.payment;
  if (!paid) return;
  detail(
    job,
    say(paper, label),
    `${say(paper, methods[paid.method])}  ·  ${formatTime(paid.at, paper.content.language)}`,
  );
}

/** Credit note and refund receipt: the paper it corrects, and why. */
export function corrects(job: Job) {
  const { paper, sheet } = job;
  const { content } = paper;
  if (!content.corrects) return;
  const { number, date, earlier } = content.corrects;
  detail(
    job,
    say(paper, words.corrects),
    `${number} ${say(paper, words.dated)} ${formatShortDate(date, content.language)}`,
    true,
  );
  if (earlier.length > 0)
    detail(job, say(paper, words.earlierNotes), earlier.join(", "));
  const why = [
    content.reason && say(paper, reasons[content.reason]),
    content.reason_typed,
  ].filter(Boolean);
  if (why.length > 0) detail(job, say(paper, words.reason), why.join(": "));
  sheet.gap(8);
}

export function notice({ sheet, paper }: Job, label: Label) {
  sheet.text(say(paper, label), { size: 11, bold: true });
  sheet.gap(6);
}
