/**
 * The Cash page's rules (SPEC › Sales history, "Daily close";
 * docs/phase-1b-plan.md §11 and §12). Pure: no database, no React.
 *
 * Every figure shown is the one platform.cash_close_preview() answered. The
 * only sums made here are the ones a person needs while typing, before the
 * database can answer: what is expected with the float they typed, counted
 * less expected, the next float, and how far a typed float is from what was
 * left. And one split for the eye: what was typed wrong and undone, taken
 * out of the refunds and the deposits given back, which hold it.
 * close_cash() works all of it out again and is the judge;
 * tests/db/cash-screens.test.ts holds the two together for every example.
 * All amounts are whole minor units.
 */
import { canCash } from "./cash-permissions";
import {
  formatMinor,
  minorDecimal,
  minorExponent,
  parseMinorUnits,
} from "./money";
import type { Role } from "./roles";

/** What moved the drawer since the last close, in the order it is shown. */
export const movementKeys = [
  "cash_in",
  "cash_refunds",
  "cash_paid_out",
  "cash_collected",
  "deposit_cash_in",
  "deposit_cash_out",
] as const;
export type MovementKey = (typeof movementKeys)[number];
export const figureKeys = [...movementKeys, "removed_before"] as const;
export type FigureKey = (typeof figureKeys)[number];
export type Figures = Record<FigureKey, number>;

/**
 * What platform.undo_payment() took back is stored among these two; on the
 * screen it has a name of its own.
 */
const undoneIn = {
  cash_refunds: "payment_undone",
  deposit_cash_out: "deposit_undone",
} as const;
export type Undone = Record<keyof typeof undoneIn, number>;
/** The lines as they are shown, in their order; the undone ones only when there is something. */
export const lineKeys = [
  "cash_in",
  "cash_refunds",
  "payment_undone",
  "cash_paid_out",
  "cash_collected",
  "deposit_cash_in",
  "deposit_cash_out",
  "deposit_undone",
] as const;
export type LineKey = (typeof lineKeys)[number];
export const undoneLines: readonly LineKey[] = Object.values(undoneIn);

/** The line a movement stands in. */
export const lineOf = (row: Pick<CashRow, "bucket" | "undone">): LineKey =>
  row.undone && row.bucket in undoneIn
    ? undoneIn[row.bucket as keyof Undone]
    : row.bucket;

/** How much of the two figures was undone, by the rows they came with. */
export function undoneOf(rows: CashRow[]): Undone {
  const sum = (key: LineKey) =>
    rows.reduce((n, r) => (lineOf(r) === key ? n + Math.abs(r.amount) : n), 0);
  return {
    cash_refunds: sum("payment_undone"),
    deposit_cash_out: sum("deposit_undone"),
  };
}

/** The figures as lines: together always what the database gave. */
export function shownLines(
  figures: Pick<Figures, MovementKey>,
  undone: Undone,
): Record<LineKey, number> {
  // Read a moment later than the figures it may hold more than they do.
  const payment = Math.min(undone.cash_refunds, figures.cash_refunds);
  const deposit = Math.min(undone.deposit_cash_out, figures.deposit_cash_out);
  return {
    cash_in: figures.cash_in,
    cash_refunds: figures.cash_refunds - payment,
    payment_undone: payment,
    cash_paid_out: figures.cash_paid_out,
    cash_collected: figures.cash_collected,
    deposit_cash_in: figures.deposit_cash_in,
    deposit_cash_out: figures.deposit_cash_out - deposit,
    deposit_undone: deposit,
  };
}

/** The movements that take cash out of the drawer: shown with a minus. */
export const outgoing: readonly (FigureKey | LineKey)[] = [
  "cash_refunds",
  "payment_undone",
  "cash_paid_out",
  "cash_collected",
  "deposit_cash_out",
  "deposit_undone",
  "removed_before",
];

export type CashRow = {
  source: "payment" | "expense" | "collection";
  id: string;
  /** The day at the location, "YYYY-MM-DD". */
  business_date: string;
  bucket: MovementKey;
  /** Signed: what it did to the drawer. */
  amount: number;
  at: string;
  order_id: string | null;
  order_number: number | null;
  /** Who recorded it. */
  who: string | null;
  /** Who took it (a collection only). */
  collected_by: string | null;
  /** A close already covers its day. */
  late: boolean;
  /** It takes back an entry typed wrong (platform.undo_payment()). */
  undone?: boolean;
};

/** platform.cash_close_preview()'s answer. */
export type CashPreview = {
  ok: true;
  today: string;
  timezone: string;
  currency: string;
  start_date: string;
  last_close: {
    id: string;
    business_date: string;
    at: string;
    closed_by: string;
    expected_cash: number;
    counted_cash: number;
    difference: number;
    cash_removed: number;
  } | null;
  closed_today: boolean;
  float_carried: number | null;
  reopened_float: number | null;
  /** Handed back whole as close_cash()'s "seen". */
  figures: Figures;
  /** What should be in the drawer now; null when no float is known. */
  drawer_now: number | null;
  rows: CashRow[];
  dated_ahead: CashRow[];
  other_takings: {
    method: string;
    received: number;
    refunded: number;
    undone: number;
  }[];
};

export type PreviewRead =
  | { kind: "ready"; preview: CashPreview }
  /** The database does not have the cash close (whole) yet. */
  | { kind: "unavailable" }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };

/** The database's answer, as it is; nothing in it is worked out again. */
export function previewFrom(data: unknown): PreviewRead {
  const answer = (data ?? {}) as Record<string, unknown>;
  if (answer.ok === false)
    return { kind: "refused", reason: String(answer.reason) };
  const figures = (answer.figures ?? {}) as Record<string, unknown>;
  if (
    answer.ok !== true ||
    !("drawer_now" in answer) ||
    !figureKeys.every((key) => typeof figures[key] === "number")
  )
    return { kind: "unavailable" };
  return { kind: "ready", preview: answer as CashPreview };
}

// ------------------------------------------------------------------ amounts

/** An amount typed in a box: minor units, null when blank. */
export function readAmount(
  text: string,
  currency: string,
): number | null | "invalid" {
  const minor = parseMinorUnits(text, currency);
  if (minor === null || minor === "invalid") return minor;
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : "invalid";
}

/** An amount for a box: "2000", "300.50". Never below 0. */
export function amountText(minor: number, currency: string): string {
  const text = minorDecimal(BigInt(minor), currency);
  return minorExponent(currency) > 0 ? text.replace(/\.0+$/, "") : text;
}

/** "฿7,000", "−฿300.50": the short symbol, a true minus sign in front. */
export function cashMoney(
  minor: number,
  currency: string,
  locale: string,
): string {
  const text = formatMinor(BigInt(Math.abs(minor)), currency, locale, {
    currencyDisplay: "narrowSymbol",
  });
  return minor < 0 ? `−${text}` : text;
}

// ------------------------------------------------- the sums made while typing

/** expected = float + in − refunds − paid out − collected + deposits in − deposits out. */
export function expectedCash(openingFloat: number, f: Figures): number {
  return (
    openingFloat +
    f.cash_in -
    f.cash_refunds -
    f.cash_paid_out -
    f.cash_collected +
    f.deposit_cash_in -
    f.deposit_cash_out
  );
}

export type CloseField = "float" | "drawer" | "before" | "takenNow" | "note";

/** The close as it is being typed. It survives every refusal. */
export type CloseState = {
  /** One idempotency key per opened form, never per tap. */
  key: string;
  currency: string;
  /** The day being closed, as the database named it. */
  date: string;
  /** What the last close left, and that close's day. */
  carried: number | null;
  carriedFrom: string | null;
  /** With no live close: the opening float of the one that was reopened. */
  reopened: number | null;
  /** The figures as received: sent back as they are. */
  seen: Figures;
  /** The figures they replaced, when they moved while the form was open. */
  was: Figures | null;
  /** How much of each was undone: only names the lines, never sent. */
  undone: Undone;
  undoneWas: Undone;
  typed: Record<CloseField, string>;
  /** "Already taken out" was typed by a person. */
  beforeTyped: boolean;
  /** Why the last try was refused. */
  problem: string | null;
  /** Who closed the day already, and when. */
  closed?: { by: string; at: string };
};

export function openClose(preview: CashPreview, key: string): CloseState {
  const float = preview.float_carried ?? preview.reopened_float;
  const { currency, figures } = preview;
  const undone = undoneOf(preview.rows);
  return {
    key,
    currency,
    date: preview.today,
    carried: preview.float_carried,
    carriedFrom: preview.last_close?.business_date ?? null,
    reopened: preview.reopened_float,
    seen: figures,
    was: null,
    undone,
    undoneWas: undone,
    typed: {
      float: float === null ? "" : amountText(float, currency),
      drawer: "",
      before: beforeText(figures, currency),
      takenNow: "",
      note: "",
    },
    beforeTyped: false,
    problem: null,
  };
}

const beforeText = (figures: Figures, currency: string) =>
  figures.removed_before > 0
    ? amountText(figures.removed_before, currency)
    : "";

export function typeInto(
  state: CloseState,
  field: CloseField,
  value: string,
): CloseState {
  return {
    ...state,
    typed: { ...state.typed, [field]: value },
    beforeTyped: state.beforeTyped || field === "before",
    problem: null,
  };
}

export type FieldProblem = "required" | "invalid" | "tooMuch" | "needed";

export type CloseReading = {
  expected: number | null;
  /** In the drawer, plus what a reopened close had already taken out. */
  counted: number | null;
  difference: number | null;
  removedBefore: number;
  /** Taken out in all since the last close. */
  removed: number | null;
  nextFloat: number | null;
  /** The count is off, cash was put back, or the float isn't the one to start from. */
  noteNeeded: boolean;
  problems: Partial<Record<CloseField, FieldProblem>>;
};

export function readClose(state: CloseState): CloseReading {
  const { typed, seen, currency } = state;
  const problems: CloseReading["problems"] = {};
  const amount = (field: Exclude<CloseField, "note">, blank: number | null) => {
    const value = readAmount(typed[field], currency);
    if (value === "invalid") {
      problems[field] = "invalid";
      return null;
    }
    if (value === null && blank === null) problems[field] = "required";
    return value ?? blank;
  };
  const float = amount("float", null);
  const drawer = amount("drawer", null);
  const takenNow = amount("takenNow", 0);
  // Its box is shown only when a reopened close took cash out.
  const before = seen.removed_before > 0 ? amount("before", null) : 0;
  if (before !== null && before > seen.removed_before)
    problems.before = "tooMuch";
  if (drawer !== null && takenNow !== null && takenNow > drawer)
    problems.takenNow = "tooMuch";

  const expected = float === null ? null : expectedCash(float, seen);
  const counted = drawer === null || before === null ? null : drawer + before;
  const removed =
    before === null || takenNow === null ? null : before + takenNow;
  const difference =
    counted === null || expected === null ? null : counted - expected;
  const noteNeeded =
    (difference !== null && difference !== 0) ||
    (before !== null && before < seen.removed_before) ||
    floatFlag(state) !== null;
  if (noteNeeded && !typed.note.trim()) problems.note = "needed";
  return {
    expected,
    counted,
    difference,
    removedBefore: before ?? 0,
    removed,
    nextFloat:
      counted === null || removed === null || problems.takenNow
        ? null
        : counted - removed,
    noteNeeded,
    problems,
  };
}

/**
 * How far the typed float is from what the last close left, or, when the
 * only close was reopened, from that close's own float (no date then); null
 * when it isn't, and on a first close.
 */
export function floatFlag(
  state: CloseState,
): { by: number; date: string | null } | null {
  const float = readAmount(state.typed.float, state.currency);
  const start = state.carried ?? state.reopened;
  if (start === null || typeof float !== "number" || float === start)
    return null;
  return { by: float - start, date: state.carriedFrom };
}

/** close_cash()'s request, or null while something typed is wrong. */
export function closeRequest(state: CloseState, locationId: string) {
  const read = readClose(state);
  if (Object.keys(read.problems).length > 0) return null;
  return {
    location_id: locationId,
    business_date: state.date,
    opening_float: readAmount(state.typed.float, state.currency) as number,
    counted_cash: read.counted as number,
    cash_removed: read.removed as number,
    cash_removed_before: read.removedBefore,
    seen: state.seen,
    note: state.typed.note.trim() || null,
    idempotency_key: state.key,
  };
}
export type CloseRequest = NonNullable<ReturnType<typeof closeRequest>>;

export type Refused = { ok: false; reason: string } & Record<string, unknown>;

/** The form after a refusal: nothing was written, nothing typed is lost. */
export function afterAnswer(state: CloseState, answer: Refused): CloseState {
  const next = { ...state, problem: answer.reason };
  if (answer.reason === "figures_changed" && answer.figures) {
    const seen = answer.figures as Figures;
    return {
      ...next,
      was: state.seen,
      seen,
      undoneWas: state.undone,
      undone: (answer.undone as Undone | undefined) ?? state.undone,
      typed: state.beforeTyped
        ? state.typed
        : { ...state.typed, before: beforeText(seen, state.currency) },
    };
  }
  // The last close left something else than this form knew.
  if (
    answer.reason === "note_needed" &&
    typeof answer.float_carried === "number"
  )
    return {
      ...next,
      carried: answer.float_carried,
      carriedFrom:
        typeof answer.float_from === "string" ? answer.float_from : null,
    };
  if (
    answer.reason === "note_needed" &&
    typeof answer.reopened_float === "number"
  )
    return {
      ...next,
      carried: null,
      carriedFrom: null,
      reopened: answer.reopened_float,
    };
  if (answer.reason === "date_changed" && typeof answer.today === "string")
    return { ...next, date: answer.today };
  if (answer.reason === "already_closed" && answer.closed_by)
    return {
      ...next,
      closed: { by: String(answer.closed_by), at: String(answer.at) },
    };
  return next;
}

// ------------------------------------------------------------------- hints

export type CollectHints = {
  /** More than this should be in the drawer: a warning, never a refusal. */
  over: number | null;
  /** Today is closed: ask first; then who reopens it. */
  closedToday: "reopen" | "ask" | null;
  /** The last close's day, now past: it can't be reopened any more. */
  dayPassed: string | null;
};

/**
 * The hints of "Collect cash" (§12). The warning uses drawer_now, never
 * expected cash: after a reopen expected cash still holds what was taken
 * out at closing, and the drawer does not.
 */
export function collectHints(
  preview: Pick<CashPreview, "drawer_now" | "closed_today" | "last_close">,
  amount: number | null,
  role: Role,
): CollectHints {
  const { drawer_now, closed_today, last_close } = preview;
  return {
    over:
      drawer_now !== null && amount !== null && amount > drawer_now
        ? drawer_now
        : null,
    closedToday: !closed_today
      ? null
      : canCash(role, "reopen")
        ? "reopen"
        : "ask",
    dayPassed: !closed_today && last_close ? last_close.business_date : null,
  };
}

/**
 * Today's collections no close has counted yet, as the database listed them.
 * "Collect cash" shows them before it saves: the owner takes one amount and
 * tells two people, and the second one sees that it is there.
 */
export function collectedToday(
  preview: Pick<CashPreview, "rows" | "today">,
): CashRow[] {
  return preview.rows.filter(
    (r) => r.source === "collection" && r.business_date === preview.today,
  );
}

/**
 * What "Record" stands for on "Collect cash": whether the day is closed, and
 * the collections it is shown under. A press right after it changed was
 * meant for what was there before (components/cash/settle.ts).
 */
export const collectMeaning = (
  preview: Pick<CashPreview, "rows" | "today" | "closed_today">,
): string =>
  JSON.stringify([
    preview.closed_today,
    ...collectedToday(preview).map((r) => r.id),
  ]);

/** The same for "Close the day": the day, and the figures it is closed on. */
export const closeMeaning = (
  state: Pick<CloseState, "date" | "seen">,
): string =>
  JSON.stringify([state.date, ...figureKeys.map((key) => state.seen[key])]);

/**
 * "Taken out now" is filled in although cash collected is already in this
 * close: how much was collected, to ask whether it is the same money.
 */
export function takenOutAsk(state: CloseState): number | null {
  const takenNow = readAmount(state.typed.takenNow, state.currency);
  return typeof takenNow === "number" &&
    takenNow > 0 &&
    state.seen.cash_collected > 0
    ? state.seen.cash_collected
    : null;
}

// -------------------------------------------------------------------- days

export type RowGroup = {
  kind: "today" | "afterClose" | "notClosed" | "late";
  date: string;
  rows: CashRow[];
};

/** The uncounted movements by day: today first, then the earlier days. */
export function rowGroups(
  preview: Pick<CashPreview, "rows" | "today" | "closed_today">,
): RowGroup[] {
  const byDay = new Map<string, CashRow[]>();
  for (const row of preview.rows)
    byDay.set(row.business_date, [
      ...(byDay.get(row.business_date) ?? []),
      row,
    ]);
  return [...byDay]
    .map(([date, rows]): RowGroup => ({
      kind:
        date === preview.today
          ? preview.closed_today
            ? "afterClose"
            : "today"
          : rows[0].late
            ? "late"
            : "notClosed",
      date,
      rows,
    }))
    .sort((a, b) =>
      a.date === preview.today
        ? -1
        : b.date === preview.today
          ? 1
          : a.date.localeCompare(b.date),
    );
}

/** The calendar day before "YYYY-MM-DD". */
function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** The location had closed before, and its last live close is older than yesterday. */
export function yesterdayNotClosed(
  preview: Pick<CashPreview, "today" | "start_date" | "last_close">,
): boolean {
  const yesterday = dayBefore(preview.today);
  return (
    preview.start_date <= yesterday &&
    (preview.last_close?.business_date ?? "") < yesterday
  );
}
