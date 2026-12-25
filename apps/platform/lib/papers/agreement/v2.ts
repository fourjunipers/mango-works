/**
 * The rental agreement, DRAWING 2 (`agreements.drawing`): the parts of the
 * page the customer signed, in its order, its language and its words
 * (words/v2.ts; words/pdf-v2.ts has what only the paper says). Drawing 1 is the
 * agreement of templates/v1, which no real paper uses. **Never changed once
 * a real agreement was signed with it**: another look or other words are
 * drawing 3, beside this one.
 */
import { readTerms, type Block, type Words } from "../../agreement/terms";
import { countries } from "../../agreement/words/countries-v2";
import { pdfWords, type PdfWords } from "../../agreement/words/pdf-v2";
import { fill, words, type Words as PageWords } from "../../agreement/words/v2";
import { formatAmount, formatDate } from "../format";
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
  const { order, language, signed } = paper;
  const only = pdfWords[language];
  const at = signed?.signed_at ?? paper.printedAt!;
  return {
    title: `${words[language].title}, ${fill(words[language].order, { number: order.number })}`,
    date: localTime(at, order.time_zone).slice(0, 10),
    footer:
      [
        signed ? null : only.notSigned,
        hasSigns([order, paper.texts, signed?.details])
          ? only.signMeans(SIGN)
          : null,
      ]
        .filter((line) => line !== null)
        .map(shown)
        .join("\n") || null,
  };
}

type Job = {
  sheet: Sheet;
  paper: AgreementPaper;
  /** The page's words, and the paper's own. */
  say: PageWords;
  only: PdfWords;
};

/** "25 December 2026", and with its time, at the shop. */
const day = ({ paper: { order, language } }: Job, at: string) =>
  formatDate(localTime(at, order.time_zone).slice(0, 10), language);
const moment = (job: Job, at: string) =>
  `${day(job, at)}, ${localTime(at, job.paper.order.time_zone).slice(11)}`;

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
  job.sheet.need(80);
  job.sheet.keep(() => {
    heading(job, name);
    first();
  });
}

function head(job: Job) {
  const { sheet, paper, say, only } = job;
  const { order } = paper;
  const number = fill(say.order, { number: order.number });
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
  sheet.text(shown(only.notSigned), { size: 12, bold: true });
  sheet.text(shown(only.printed(day(job, paper.printedAt))), {
    ...SMALL,
    color: SOFT,
  });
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
  return groups.map((group, i) => () => {
    // The first stands under its part's name, and part() made room for both:
    // a new page here would leave that name behind.
    if (i > 0 && group.length > 1) sheet.need(60);
    sheet.keep(() => group.forEach(draw));
  });
}

/** The notice first, as on the page: it is read before anything is typed. */
function details(job: Job) {
  const { paper, say, only, sheet } = job;
  const { notice } = paper.texts;
  if (notice) {
    const [first, ...rest] = blocks(job, notice);
    part(job, say.details, () => {
      sheet.text(shown(say.notice), { bold: true });
      sheet.gap(2);
      first?.();
    });
    for (const block of rest) block();
    // On a signed one it isn't stored, so it isn't claimed.
    if (!paper.signed) boxed(job, say.read, false);
    sheet.gap(4);
  }
  const typed = () => {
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
    detail(job, say.phone, details.phone ?? (erased_at ? only.erased : ""));
    if (details.email) detail(job, say.email, details.email);
    if (details.address) detail(job, say.address, details.address);
  };
  if (notice) sheet.keep(typed);
  else part(job, say.details, typed);
  sheet.gap(4);
}

const figure = (minor: number, decimals: number) =>
  (minor < 0 ? "−" : "") + formatAmount(Math.abs(minor), decimals);
const withCurrency = ({ paper: { order } }: Job, minor: number) =>
  `${figure(minor, order.decimals)} ${order.currency}`;

/** The database's word for a line in ours: as the page has it (show.ts, lineName()). */
function lineName(
  say: PageWords,
  { kind, name, quantity }: AgreementPaper["order"]["lines"][number],
) {
  if (kind === "credit")
    return name === null ? say.credit : fill(say.creditFor, { name });
  if (name === null) return kind === "marketplace_fee" ? say.fee : say.extra;
  return quantity > 1 ? fill(say.quantity, { count: quantity, name }) : name;
}

type Line = AgreementPaper["order"]["lines"][number];

/**
 * A long rental's months are stored in any order (they are signed as they
 * came): each bike's stand by their dates here, in the places its months
 * have. Every other line stays where it is.
 */
function byDate(lines: readonly Line[]): Line[] {
  const monthOf = (line: Line) =>
    line.kind === "period" && line.from !== null ? line.rental_id : null;
  const months = new Map<string, Line[]>();
  for (const line of lines) {
    const bike = monthOf(line);
    if (bike !== null) months.set(bike, [...(months.get(bike) ?? []), line]);
  }
  for (const of of months.values())
    of.sort((a, b) => Date.parse(a.from!) - Date.parse(b.from!));
  return lines.map((line) => {
    const bike = monthOf(line);
    return bike === null ? line : months.get(bike)!.shift()!;
  });
}

function rental(job: Job) {
  const { paper, say, only, sheet } = job;
  const { order } = paper;
  const dates = (rented: {
    starts_at: string;
    ends_at: string;
    place: string;
  }) => {
    detail(job, say.pickup, moment(job, rented.starts_at));
    detail(job, say.return, moment(job, rented.ends_at));
    detail(job, say.place, rented.place);
    sheet.gap(5);
  };
  const bikes = order.bikes.map(
    (bike) => () =>
      sheet.keep(() => {
        sheet.text(shown(bike.name), { bold: true });
        for (const unit of bike.units)
          if ("plate" in unit) detail(job, say.plate, unit.plate);
          else if (unit.frame_number) detail(job, say.frame, unit.frame_number);
        dates(bike);
      }),
  );
  const others = order.others.map(
    (other, i) => () =>
      sheet.keep(() => {
        if (i === 0) {
          sheet.text(shown(say.also), { bold: true });
          sheet.gap(2);
        }
        sheet.text(
          shown(
            fill(say.quantity, { count: other.quantity, name: other.name }),
          ),
        );
        dates(other);
      }),
  );
  const [first, ...rest] = [...bikes, ...others];
  part(job, say.rental, first ?? (() => {}));
  for (const thing of rest) thing();
  sheet.text(shown(only.times(order.time_zone)), { size: 8.5, color: SOFT });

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
  const lines = byDate(order.lines).map(
    (line) => () =>
      sheet.keep(() => {
        money(lineName(say, line), figure(line.amount, order.decimals));
        if (line.from && line.to)
          sheet.text(
            shown(`${moment(job, line.from)} – ${moment(job, line.to)}`),
            { size: 8.5, color: SOFT },
          );
        sheet.gap(2);
      }),
  );
  const [firstLine, ...moreLines] = lines;
  part(job, say.price, firstLine ?? (() => {}));
  for (const line of moreLines) line();
  sheet.keep(() => {
    if (order.vat_on_top !== 0)
      money(say.vat, figure(order.vat_on_top, order.decimals));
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

/** How many vehicles one cover answer counts for: as the page counts them (show.ts, vehicles()). */
const vehicles = ({ paper: { order } }: Job) =>
  order.bikes.reduce((sum, bike) => sum + Math.max(1, bike.units.length), 0);

/** Was the question asked, or is it, on a paper to sign? */
const asked = ({ paper: { texts, order, signed } }: Job) =>
  texts.question !== null &&
  (signed ? signed.answer === "yes" || signed.answer === "no" : !order.cover);

function choices(job: Job) {
  const { paper, say, sheet } = job;
  const { ticks, question } = paper.texts;
  const [first, ...rest] = ticks.map(
    (tick) => () => boxed(job, tick, paper.signed !== null),
  );
  if (first) part(job, say.ticks, first);
  for (const tick of rest) tick();

  if (asked(job) && question)
    part(job, say.cover, () => {
      sheet.text(shown(question.ask), { bold: true });
      sheet.gap(3);
      boxed(job, question.yes, paper.signed?.answer === "yes");
      boxed(job, question.no, paper.signed?.answer === "no");
      if (vehicles(job) > 1)
        sheet.text(
          shown(fill(say.coverVehicles, { count: vehicles(job) })),
          SMALL,
        );
    });
  else if (paper.order.cover)
    part(job, say.cover, () => sheet.text(shown(say.coverOnOrder)));
}

/** Date, name, total and signature: on one page, whatever stands before. */
function signing(job: Job) {
  const { paper, say, only, sheet } = job;
  const { order } = paper;
  part(job, say.sign, () => {
    detail(
      job,
      say.title,
      `${fill(say.order, { number: order.number })}  ·  ${only.version(paper.version)}`,
    );
    detail(job, say.total, withCurrency(job, order.total), true);
    detail(job, say.deposit, withCurrency(job, order.deposit), true);
    if (asked(job)) sheet.text(shown(say.answerTotal), { ...VALUE, ...SMALL });
    if (!paper.signed) {
      byHand(job, say.date);
      byHand(job, say.name);
      sheet.gap(34);
      detail(job, say.signature, BY_HAND);
      return;
    }
    const { details, signed_at, erased_at, strokes, way } = paper.signed;
    detail(job, say.date, moment(job, signed_at), true);
    detail(job, say.name, details.name, true);
    if (!strokes) {
      detail(job, say.signature, only.erasedOn(day(job, erased_at!)), true);
      return;
    }
    if (way === "device")
      sheet.text(shown(only.onDevice), { ...VALUE, ...SMALL });
    sheet.gap(6);
    sheet.strokes(strokes, { x: VALUE.x, width: 230, height: 75 });
    sheet.gap(2);
    detail(job, say.signature, "_".repeat(44));
  });
}

export function drawV2(sheet: Sheet, paper: AgreementPaper) {
  const { language, texts } = paper;
  const job: Job = {
    sheet,
    paper,
    say: words[language],
    only: pdfWords[language],
  };
  head(job);
  details(job);
  rental(job);
  const [first, ...rest] = blocks(job, texts.terms);
  part(job, job.say.terms, first ?? (() => {}));
  for (const block of rest) block();
  choices(job);
  signing(job);
}
