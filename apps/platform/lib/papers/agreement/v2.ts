/**
 * The rental agreement, DRAWING 2 (`agreements.drawing`): the parts of the
 * page the customer signed, in its order, in its language. Drawing 1 is the
 * agreement of templates/v1, which no real paper uses. **Never changed once
 * a real agreement was signed with it**: another look or other words are
 * drawing 3, beside this one.
 */
import { readTerms, type Block, type Words } from "../../agreement/terms";
import { countries } from "../../agreement/words/countries-v2";
import { words, type AgreementWords } from "../../agreement/words/v2";
import { formatAmount, formatDate, formatTime } from "../format";
import { breakWords } from "../rich";
import { MARGIN, SOFT, WIDTH, type Sheet } from "../sheet";
import { SIGN, withSigns } from "../signs";
import type { AgreementPaper } from "./content";

/** A line to write on. */
const BY_HAND = ".".repeat(76);
const SMALL = { size: 9 } as const;
const VALUE = { x: MARGIN + 125, width: WIDTH - 125 } as const;
/** Terms and notice, and how far one level stands in. */
const BODY = 9.5;
const LEVEL = 16;

/** A text as it is printed: signs for letters without a shape, Thai with its break points. */
const shown = (text: string) =>
  breakWords([{ text: withSigns(text).text, bold: false }])[0]!.text;
const shownWords = (line: Words): Words =>
  breakWords(line.map((w) => ({ ...w, text: withSigns(w.text).text })));

/** Does any text of the paper hold a letter without a shape? */
function hasSigns(value: unknown): boolean {
  if (typeof value === "string") return withSigns(value).replaced;
  return (
    value !== null &&
    typeof value === "object" &&
    Object.values(value).some(hasSigns)
  );
}

/** "2026-12-25T10:31" at the shop, of a moment in UTC. */
export function localTime(at: string, zone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Title for the window, day for the file, and the lines at every page's foot. */
export function outside(paper: AgreementPaper) {
  const say = words[paper.language];
  const at = paper.signed?.signed_at ?? paper.printedAt!;
  return {
    title: `${say.title} #${paper.order.number}`,
    date: localTime(at, paper.order.time_zone).slice(0, 10),
    footer:
      [
        paper.signed ? null : say.notSigned,
        hasSigns([paper.order, paper.texts, paper.signed?.details])
          ? say.signMeans(SIGN)
          : null,
      ]
        .filter(Boolean)
        .map((line) => shown(line!))
        .join("\n") || null,
  };
}

type Job = { sheet: Sheet; paper: AgreementPaper; say: AgreementWords };

function detail({ sheet }: Job, label: string, value: string, bold = false) {
  sheet.row([
    { text: shown(label), x: MARGIN, width: 115, ...SMALL, color: SOFT },
    { text: shown(value), ...VALUE, bold },
  ]);
}
/** The same with a line to write on, and room for a hand. */
function byHand(job: Job, label: string) {
  job.sheet.gap(7);
  detail(job, label, BY_HAND);
}

const heading = ({ sheet }: Job, text: string) => {
  sheet.gap(10);
  sheet.text(shown(text), { bold: true, size: 12 });
  sheet.rule();
};
/** A part's name never stands alone at a page's foot. */
function part(job: Job, name: string, first: () => void) {
  job.sheet.need(70);
  job.sheet.keep(() => {
    heading(job, name);
    first();
  });
}

function head({ sheet, paper, say }: Job) {
  const { order } = paper;
  const number = `${say.order} #${order.number}`;
  const line = (size: number) =>
    sheet.row([
      { text: say.title, x: MARGIN, width: WIDTH - 200, size, bold: true },
      {
        text: number,
        x: MARGIN + WIDTH - 190,
        width: 190,
        align: "right",
        bold: true,
      },
    ]);
  // Only our own short words come back on every page: a shop's name or
  // address may be longer than a head can be.
  sheet.repeat(
    () => line(18),
    () => {
      line(11);
      sheet.rule();
      sheet.gap(4);
    },
  );
  const { shop } = order;
  sheet.text(shown(shop.legal_name ?? shop.name), { size: 11, bold: true });
  if (shop.legal_name && shop.legal_name !== shop.name)
    sheet.text(shown(shop.name), SMALL);
  if (shop.place) sheet.text(shown(shop.place), SMALL);
  if (shop.address) sheet.text(shown(shop.address), SMALL);
  if (paper.signed) return;
  sheet.gap(6);
  sheet.text(shown(say.notSigned), { size: 12, bold: true });
  sheet.text(
    `${say.printed} ${formatDate(localTime(paper.printedAt, order.time_zone).slice(0, 10), paper.language)}`,
    { ...SMALL, color: SOFT },
  );
}

/** Blocks of the shop's text, as components/agreement/agreement-text.tsx shows them. */
function blocks({ sheet }: Job, text: string): (() => void)[] {
  const all = readTerms(text);
  // The marks of one level are as wide as its widest, so words stand under words.
  const marks = [0, 1, 2].map((level) =>
    Math.max(
      LEVEL - 5,
      ...all.map((b) =>
        b.kind === "item" && b.level === level
          ? sheet.wide(b.mark ?? "•", { size: BODY })
          : 0,
      ),
    ),
  );
  const draw = (block: Block) => {
    if (block.kind === "heading") {
      sheet.gap(6);
      sheet.rich([shownWords(block.words).map((w) => ({ ...w, bold: true }))], {
        x: MARGIN,
        width: WIDTH,
        size: 11,
      });
      return;
    }
    const x = MARGIN + block.level * LEVEL;
    const mark =
      block.kind === "item" ? { text: block.mark ?? "•", x } : undefined;
    const inner = mark ? marks[block.level]! + 5 : 0;
    sheet.rich(block.lines.map(shownWords), {
      x: x + inner,
      width: WIDTH - block.level * LEVEL - inner,
      size: BODY,
      mark,
    });
    sheet.gap(block.kind === "item" ? 2 : 5);
  };
  // Headings go with what follows them.
  const groups: Block[][] = [];
  let open: Block[] = [];
  for (const block of all) {
    open.push(block);
    if (block.kind === "heading") continue;
    groups.push(open);
    open = [];
  }
  if (open.length > 0) groups.push(open);
  return groups.map((group) => () => {
    if (group.length > 1) sheet.need(60);
    sheet.keep(() => group.forEach(draw));
  });
}

function shopText(job: Job, name: string, text: string) {
  const [first, ...rest] = blocks(job, text);
  part(job, name, first ?? (() => {}));
  for (const block of rest) block();
}

function customer(job: Job) {
  const { paper, say, sheet } = job;
  part(job, say.customer, () => {
    if (!paper.signed) {
      for (const label of [
        say.name,
        say.nationality,
        say.phone,
        say.email,
        say.address,
      ])
        byHand(job, label);
      return;
    }
    const { details, erased_at } = paper.signed;
    const country =
      countries[details.nationality]?.[paper.language === "th" ? 1 : 0];
    detail(job, say.name, details.name, true);
    detail(job, say.nationality, country ?? details.nationality);
    // A phone was always there; whether an email and an address were, nobody can tell any more.
    detail(job, say.phone, details.phone ?? (erased_at ? say.erased : ""));
    if (details.email) detail(job, say.email, details.email);
    if (details.address) detail(job, say.address, details.address);
  });
  sheet.gap(4);
}

const signed = (minor: number, decimals: number) =>
  (minor < 0 ? "−" : "") + formatAmount(Math.abs(minor), decimals);
const withCurrency = ({ paper: { order } }: Job, minor: number) =>
  `${signed(minor, order.decimals)} ${order.currency}`;

/** The database's word for a line in ours. */
function lineTitle(
  say: AgreementWords,
  { kind, name }: AgreementPaper["order"]["lines"][number],
) {
  if (kind === "credit") return name ? `${say.credit}: ${name}` : say.credit;
  if (kind === "marketplace_fee") return say.marketplaceFee;
  if (name) return name;
  return kind === "period"
    ? say.rentalLine
    : kind === "extra" || kind === "sale_item"
      ? say.item
      : say.extraCharge;
}

function rental(job: Job) {
  const { paper, say, sheet } = job;
  const { order, language } = paper;
  const at = (time: string) =>
    formatTime(localTime(time, order.time_zone), language);
  const bikes = order.bikes.map(
    (bike) => () =>
      sheet.keep(() => {
        detail(job, say.vehicle, bike.name, true);
        for (const unit of bike.units)
          if ("plate" in unit) detail(job, say.plate, unit.plate);
          else if (unit.frame_number) detail(job, say.frame, unit.frame_number);
        detail(job, say.pickup, at(bike.starts_at));
        detail(job, say.return, at(bike.ends_at));
        detail(job, say.place, bike.place);
        sheet.gap(5);
      }),
  );
  const others = order.others.map(
    (other, i) => () =>
      sheet.keep(() => {
        if (i === 0) sheet.text(shown(say.also), { ...SMALL, bold: true });
        sheet.text(shown(`${other.name} × ${other.quantity}`), {});
        sheet.text(
          shown(
            `${at(other.starts_at)} – ${at(other.ends_at)}  ·  ${other.place}`,
          ),
          { ...SMALL, color: SOFT },
        );
        sheet.gap(3);
      }),
  );
  const [first, ...rest] = [...bikes, ...others];
  part(job, say.rental, first ?? (() => {}));
  for (const thing of rest) thing();
  sheet.text(shown(say.times(order.time_zone)), { size: 8.5, color: SOFT });

  const money = (label: string, amount: string, bold = false) =>
    sheet.row([
      { text: shown(label), x: MARGIN, width: WIDTH - 140, bold },
      {
        text: amount,
        x: MARGIN + WIDTH - 130,
        width: 130,
        align: "right",
        bold,
      },
    ]);
  const lines = order.lines.map(
    (line) => () =>
      sheet.keep(() => {
        const count = line.quantity > 1 ? ` × ${line.quantity}` : "";
        const cover = line.cover ? `  ·  ${say.cover}` : "";
        money(
          lineTitle(say, line) + count + cover,
          signed(line.amount, order.decimals),
        );
        if (line.from && line.to)
          sheet.text(`${at(line.from)} – ${at(line.to)}`, {
            size: 8.5,
            color: SOFT,
          });
        sheet.gap(2);
      }),
  );
  const [firstLine, ...moreLines] = lines;
  part(job, say.price, firstLine ?? (() => {}));
  for (const line of moreLines) line();
  sheet.keep(() => {
    if (order.vat_on_top !== 0)
      money(say.vat, signed(order.vat_on_top, order.decimals));
    sheet.rule();
    money(say.total, withCurrency(job, order.total), true);
    money(say.deposit, withCurrency(job, order.deposit), true);
  });
}

function boxed({ sheet }: Job, text: string, ticked: boolean) {
  sheet.keep(() => {
    sheet.tickBox(MARGIN, 10, ticked);
    sheet.text(shown(text), { x: MARGIN + 16, width: WIDTH - 16 });
    sheet.gap(3);
  });
}

function choices(job: Job) {
  const { paper, say, sheet } = job;
  const { ticks, question } = paper.texts;
  const [first, ...rest] = ticks.map(
    (tick) => () => boxed(job, tick, paper.signed !== null),
  );
  if (first) part(job, say.confirmed, first);
  for (const tick of rest) tick();

  const answer =
    paper.signed?.answer ?? (paper.order.cover ? "on_order" : "asked");
  if (!question && answer !== "on_order") return;
  if (answer === "not_asked") return;
  part(job, say.cover, () => {
    if (answer === "on_order" || !question) {
      sheet.text(shown(say.coverOnOrder));
      return;
    }
    sheet.text(shown(question.ask), { bold: true });
    sheet.gap(3);
    boxed(job, question.yes, answer === "yes");
    boxed(job, question.no, answer === "no");
    if (paper.order.bikes.length > 1)
      sheet.text(shown(say.coverForAll(paper.order.bikes.length)), SMALL);
  });
}

/** Date, name, total and signature: on one page, whatever stands before. */
function signing(job: Job) {
  const { paper, say, sheet } = job;
  const { order, language } = paper;
  const day = (time: string) => formatDate(time.slice(0, 10), language);
  part(job, say.signing, () => {
    detail(
      job,
      say.title,
      `${say.order} #${order.number}  ·  ${say.terms(paper.version)}`,
    );
    detail(job, say.total, withCurrency(job, order.total), true);
    const answer =
      paper.signed?.answer ?? (paper.order.cover ? "on_order" : "asked");
    if (paper.texts.question && answer !== "on_order" && answer !== "not_asked")
      sheet.text(shown(say.totalStays), { ...VALUE, ...SMALL });
    detail(job, say.deposit, withCurrency(job, order.deposit), true);
    if (!paper.signed) {
      byHand(job, say.name);
      byHand(job, say.date);
      sheet.gap(34);
      detail(job, say.signature, BY_HAND);
      return;
    }
    const { details, signed_at, erased_at, strokes, way } = paper.signed;
    const at = localTime(signed_at, order.time_zone);
    detail(job, say.name, details.name, true);
    detail(job, say.signedOn, `${day(at)}, ${at.slice(11)}`);
    if (!strokes) {
      detail(
        job,
        say.signature,
        say.erasedOn(day(localTime(erased_at!, order.time_zone))),
        true,
      );
      return;
    }
    if (way === "device")
      sheet.text(shown(say.onDevice), { ...VALUE, ...SMALL });
    sheet.gap(6);
    sheet.strokes(strokes, { x: VALUE.x, width: 230, height: 75 });
    sheet.gap(2);
    detail(job, say.signature, "_".repeat(44));
  });
}

export function drawV2(sheet: Sheet, paper: AgreementPaper) {
  const job: Job = { sheet, paper, say: words[paper.language] };
  head(job);
  if (paper.texts.notice) shopText(job, job.say.notice, paper.texts.notice);
  customer(job);
  rental(job);
  shopText(job, job.say.terms(paper.version), paper.texts.terms);
  choices(job);
  signing(job);
}
