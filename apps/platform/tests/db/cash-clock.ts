/**
 * The day a cash close test runs on.
 *
 * close_cash() closes TODAY only, by the database's clock read after its
 * lock, and has no way to be told another day. So:
 *
 *  - onFixedDay(): for every money example. One transaction, always rolled
 *    back. Inside it each cash function is replaced by its own stored text
 *    with its ONE clock read swapped for a transaction-local setting
 *    (swapClock()), and is then called by its real name, as the member. No
 *    other session ever sees the swap and nothing is committed: the shipped
 *    functions have no switch. The text is read from the database at each
 *    run, so a cut made in the real function is a cut here.
 *  - middayZone(): for everything that runs on the real clock with the
 *    functions unchanged. A time zone in which it is about midday now, so
 *    no such test runs near midnight.
 *
 * The fixed days are in January 2038, whose weekdays are those of January
 * 2027 (4 January is a Monday in both), the plan's examples. They lie ahead
 * of when the rows are written for as long as this runs, so a row's
 * created_at (the real clock's) is before its own time and the later of the
 * two is its own time, on any day. A back-dated row says its created_at.
 */
import { randomUUID } from "node:crypto";
import { sqlValue, watch, type TestTenant } from "./helpers";

export type Role = "owner" | "manager" | "staff" | "mechanic" | "driver";

/** The cash functions that read the clock: each reads it once. */
export const CLOCKED = [
  "platform.cash_close_preview(uuid,uuid)",
  "platform.close_cash(uuid,jsonb)",
  "platform.reopen_cash_close(uuid,uuid,text)",
  "platform.record_cash_expense(uuid,jsonb)",
  "platform.void_cash_expense(uuid,uuid,text)",
  "platform.record_cash_collection(uuid,jsonb)",
  "platform.void_cash_collection(uuid,uuid,text)",
] as const;

export const CLOCK_READ = "clock_timestamp()";
export const CLOCK_SETTING =
  "(current_setting('cash_test.clock')::timestamp with time zone)";

const WORD = "'(now|today|tomorrow|yesterday)'";
/**
 * Any other way to read the time: none may be in a function's code. The
 * words 'now' and 'today' are clocks only as a date or a time (cast, typed or
 * assigned); as a key of an answer they are text.
 */
const OTHER_CLOCKS = new RegExp(
  [
    "\\b(now|transaction_timestamp|statement_timestamp|timeofday)\\s*\\(",
    "\\b(current_date|current_time|current_timestamp|localtime|localtimestamp)\\b",
    `${WORD}\\s*(::|as\\b)`,
    `(\\b(date|time|timestamp|timestamptz|zone)|:=)\\s*${WORD}`,
  ].join("|"),
  "i",
);

/**
 * A function's text with its one clock read swapped for the test's setting.
 * Refuses (throws) a text with none, with more than one, or with another
 * way to read the time in its code.
 */
export function swapClock(text: string): string {
  const parts = text.split(CLOCK_READ);
  if (parts.length !== 2)
    throw new Error(
      `swapClock: ${parts.length - 1} reads of ${CLOCK_READ}, expected exactly 1`,
    );
  const code = text.replace(/--[^\n]*/g, "");
  if (/clock_timestamp/i.test(code.replace(CLOCK_READ, "")))
    throw new Error("swapClock: another read of the clock, written otherwise");
  const other = OTHER_CLOCKS.exec(code);
  if (other) throw new Error(`swapClock: another clock, ${other[0]}`);
  return parts.join(CLOCK_SETTING);
}

/** The stored text of each clocked function. */
export const storedText = (name: string) =>
  sqlValue(`select pg_get_functiondef('${name}'::regprocedure);`);

/** The md5 of each clocked function as every session sees it, one per line. */
export const STORED_MD5S = `select p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text, '')
  from pg_proc p
  where p.oid = any (array[${CLOCKED.map((n) => `'${n}'`).join(", ")}]::regprocedure[]::oid[])
  order by 1;`;

// ------------------------------------------------------------------ fixed day

/** A time on a day of January 2038 at the shop (Bangkok, UTC+7). */
export const jan = (day: number, time = "12:00") =>
  `2038-01-${String(day).padStart(2, "0")}T${time}${time.length === 5 ? ":00" : ""}+07:00`;

/** Baht to satang. */
export const thb = (baht: number) => Math.round(baht * 100);

export type Figures = {
  cash_in: number;
  cash_refunds: number;
  cash_paid_out: number;
  cash_collected: number;
  deposit_cash_in: number;
  deposit_cash_out: number;
  removed_before: number;
};
export type PreviewRow = {
  source: string;
  id: string;
  business_date: string;
  bucket: string;
  amount: number;
  at: string;
  order_id: string | null;
  order_number: number | null;
  who: string | null;
  /** Who took a collection; null on every other row. */
  collected_by: string | null;
  late: boolean;
};
export type Preview = {
  ok: boolean;
  reason?: string;
  today: string;
  start_date: string;
  timezone: string;
  currency: string;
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
  figures: Figures;
  /** What should be in the drawer now; null with no close at all. */
  drawer_now: number | null;
  rows: PreviewRow[];
  dated_ahead: PreviewRow[];
  other_takings: { method: string; received: number; refunded: number }[];
};
export type CloseAnswer = {
  ok: boolean;
  reason?: string;
  repeat?: boolean;
  close_id: string;
  [key: string]: unknown;
};

const literal = (v: unknown) =>
  v === null || v === undefined
    ? "null"
    : typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : `'${String(v).replaceAll("'", "''")}'`;

/** What a refused (raised) call says: its SQLSTATE and its message. */
export type Raised = { code: string; message: string };

/**
 * The body of a close_cash() request from what the screen was shown: the
 * seven figures handed back as seen, the carried float, what was already
 * taken out unless `more` lowers it. `drawer` is what staff count in it.
 */
export function closeRequest(
  shown: Preview,
  locationId: string,
  drawer: number,
  more: Record<string, unknown> = {},
): Record<string, unknown> {
  const before = (more.cash_removed_before ??
    shown.figures.removed_before) as number;
  return {
    location_id: locationId,
    business_date: shown.today,
    opening_float: shown.float_carried ?? shown.reopened_float ?? 0,
    counted_cash: drawer + before,
    cash_removed: before,
    cash_removed_before: before,
    seen: shown.figures,
    note: null,
    idempotency_key: randomUUID(),
    ...more,
  };
}

/** One shop's fixed day, in a transaction that is always rolled back. */
export class FixedDay {
  constructor(
    readonly shop: TestTenant,
    readonly locationId: string,
  ) {}

  /** Statements as the database's owner; throws psql's error. */
  async run(statements: string): Promise<string> {
    const { out, failed } = await watch(statements);
    if (failed) throw new Error(`On the fixed day: ${failed}`);
    return out;
  }

  /** Sets the clock the cash functions read. */
  async clock(at: string) {
    await this.run(`set local cash_test.clock = '${at}';`);
  }

  /** A call as a member, as the API makes it; raised errors are answered. */
  async call<T>(
    who: Role | { id: string },
    call: string,
  ): Promise<{ answer: T | null; raised: Raised | null }> {
    const id = typeof who === "string" ? this.shop.members[who].id : who.id;
    const claims = JSON.stringify({ sub: id, role: "authenticated" });
    const { out, failed } = await watch(
      [
        `do $$ begin perform set_config('request.jwt.claims', '${claims}', true); end $$;`,
        "set local role authenticated;",
        `select ${call};`,
        "reset role;",
        "do $$ begin perform set_config('request.jwt.claims', '', true); end $$;",
      ].join("\n"),
    );
    if (failed) {
      const error = /ERROR:\s+([0-9A-Z]{5}): ([^\r\n]*)/.exec(failed);
      if (!error) throw new Error(`On the fixed day: ${failed}`);
      return { answer: null, raised: { code: error[1], message: error[2] } };
    }
    // psql prints each statement's tag (DO, SET) beside the answer.
    const json = out.split("\n").find((line) => line.startsWith("{"));
    if (!json) throw new Error(`On the fixed day, no answer: ${out}`);
    return { answer: JSON.parse(json) as T, raised: null };
  }

  private async answered<T>(who: Role | { id: string }, call: string) {
    const { answer, raised } = await this.call<T>(who, call);
    if (raised) throw new Error(`${raised.code} ${raised.message}`);
    return answer as T;
  }

  preview(who: Role = "staff", locationId = this.locationId) {
    return this.answered<Preview>(
      who,
      `platform.cash_close_preview('${this.shop.id}', '${locationId}')`,
    );
  }

  /** close_cash() with the request as given. */
  send(who: Role, request: unknown) {
    return this.call<CloseAnswer>(
      who,
      `platform.close_cash('${this.shop.id}', ${literal(JSON.stringify(request))}::jsonb)`,
    );
  }

  /** Preview, count, close: as staff do it. `drawer` is what is in it. */
  async close(
    drawer: number,
    more: Record<string, unknown> = {},
    who: Role = "staff",
  ) {
    const shown = await this.preview(who);
    const request = closeRequest(shown, this.locationId, drawer, more);
    const { answer, raised } = await this.send(who, request);
    if (raised) throw new Error(`${raised.code} ${raised.message}`);
    return { shown, request, answer: answer as CloseAnswer };
  }

  reopen(
    closeId: string,
    reason: string | null = "Recount",
    who: Role = "owner",
  ) {
    return this.answered<CloseAnswer>(
      who,
      `platform.reopen_cash_close('${this.shop.id}', '${closeId}', ${literal(reason)})`,
    );
  }

  /** A close's row. */
  async row(closeId: string): Promise<Record<string, unknown>> {
    return JSON.parse(
      await this.run(
        `select to_jsonb(c) from platform.cash_closes c where c.id = '${closeId}';`,
      ),
    ) as Record<string, unknown>;
  }

  /** A close's items: [day, bucket, amount, late, live], in a fixed order. */
  async items(closeId: string): Promise<unknown[][]> {
    return JSON.parse(
      await this.run(
        `select coalesce(jsonb_agg(jsonb_build_array(i.business_date, i.bucket, i.amount, i.late, i.live)
           order by i.business_date, i.bucket, i.amount), '[]')
         from platform.cash_close_items i where i.close_id = '${closeId}';`,
      ),
    ) as unknown[][];
  }

  /** How many closes and items the location has. */
  written() {
    return this.run(
      `select (select count(*) from platform.cash_closes c where c.tenant_id = '${this.shop.id}')
         || ' ' || (select count(*) from platform.cash_close_items i where i.tenant_id = '${this.shop.id}');`,
    );
  }

  private orders = 0;
  /** Which order each ledger row is on. */
  private readonly orderOf = new Map<string, string>();
  private orderSql(id: string, status: string) {
    const n = ++this.orders;
    const code = `${"ABCDEFGH"[n % 8]}${"ABCDEFGH"[(n >> 3) % 8]}${"ABCDEFGH"[(n >> 6) % 8]}DAY`;
    return `insert into platform.orders (id, tenant_id, number, code, status, channel, mode, currency)
       values ('${id}', '${this.shop.id}', ${100 + n}, '${code}', '${status}', 'walk_in', 'staff', '${this.shop.currency}');`;
  }
  /** An order with nothing on it. */
  async order(status = "booked"): Promise<string> {
    const id = randomUUID();
    await this.run(this.orderSql(id, status));
    return id;
  }

  /**
   * A ledger row, written by hand (cash-close.test.ts holds the real ledger
   * functions' rows against cash_moves()), on an order of its own unless
   * said. Answers its id.
   */
  async ledgerRow(
    kind: string,
    method: string | null,
    amount: number,
    at: string,
    more: Record<string, unknown> = {},
  ): Promise<string> {
    const id = randomUUID();
    const order_id = (more.order_id as string | undefined) ?? randomUUID();
    const row: Record<string, unknown> = {
      id,
      tenant_id: this.shop.id,
      kind,
      method,
      amount,
      currency: this.shop.currency,
      source: "staff",
      recorded_by: this.shop.members.staff.id,
      received_at: at,
      ...more,
      order_id,
    };
    const columns = Object.keys(row);
    await this.run(
      `${more.order_id ? "" : this.orderSql(order_id, "booked")}
       insert into platform.payments (${columns.join(", ")}) values (${columns.map((c) => literal(row[c])).join(", ")});`,
    );
    this.orderOf.set(id, order_id);
    return id;
  }

  /** A payment, on an order of its own unless said. */
  paid(
    amount: number,
    at: string,
    method = "cash",
    more: Record<string, unknown> = {},
  ) {
    return this.ledgerRow("payment", method, amount, at, more);
  }

  /** A refund of a payment. */
  async refunded(
    paymentId: string,
    amount: number,
    at: string,
    method = "cash",
  ) {
    return this.ledgerRow("refund", method, amount, at, {
      order_id: this.orderOf.get(paymentId),
      refunds_payment_id: paymentId,
    });
  }

  depositIn(
    amount: number,
    at: string,
    method = "cash",
    more: Record<string, unknown> = {},
  ) {
    return this.ledgerRow("deposit_in", method, amount, at, more);
  }

  async depositOut(
    depositId: string,
    amount: number,
    at: string,
    method = "cash",
  ) {
    return this.ledgerRow("deposit_out", method, amount, at, {
      order_id: this.orderOf.get(depositId),
      deposit_source_id: depositId,
    });
  }

  /** A deposit kept: the capture, and its payment with method deposit. */
  async depositKept(depositId: string, amount: number, at: string) {
    const order_id = this.orderOf.get(depositId);
    const capture_id = await this.ledgerRow(
      "deposit_capture",
      null,
      amount,
      at,
      {
        order_id,
        deposit_source_id: depositId,
      },
    );
    return this.paid(amount, at, "deposit", { order_id, capture_id });
  }

  /** Cash paid out, through record_cash_expense() at the clock. */
  async spent(amount: number, who: Role = "staff"): Promise<string> {
    const answer = await this.answered<{ ok: boolean; expense_id: string }>(
      who,
      `platform.record_cash_expense('${this.shop.id}', ${literal(
        JSON.stringify({
          location_id: this.locationId,
          amount,
          category: "fuel",
          description: "Fuel",
          idempotency_key: randomUUID(),
        }),
      )}::jsonb)`,
    );
    if (!answer.ok) throw new Error(JSON.stringify(answer));
    return answer.expense_id;
  }

  voidExpense(expenseId: string, who: Role = "owner") {
    return this.answered<CloseAnswer>(
      who,
      `platform.void_cash_expense('${this.shop.id}', '${expenseId}', 'Typed twice')`,
    );
  }

  /**
   * Cash collected, through record_cash_collection() at the clock, taken by
   * whoever records it unless `more` says who.
   */
  async collected(
    amount: number,
    who: Role = "staff",
    more: Record<string, unknown> = {},
  ): Promise<string> {
    const answer = await this.answered<{ ok: boolean; collection_id: string }>(
      who,
      `platform.record_cash_collection('${this.shop.id}', ${literal(
        JSON.stringify({
          location_id: this.locationId,
          amount,
          idempotency_key: randomUUID(),
          ...more,
        }),
      )}::jsonb)`,
    );
    if (!answer.ok) throw new Error(JSON.stringify(answer));
    return answer.collection_id;
  }

  voidCollection(collectionId: string, who: Role = "owner") {
    return this.answered<CloseAnswer>(
      who,
      `platform.void_cash_collection('${this.shop.id}', '${collectionId}', 'Typed twice')`,
    );
  }

  /** The location's zone, as its owner corrects it. */
  async zone(timezone: string) {
    await this.run(
      `update platform.locations set timezone = '${timezone}' where id = '${this.locationId}';`,
    );
  }
}

/**
 * Runs `test` on a fixed day of `shop`: the clock starts at `at`. Everything
 * it writes is rolled back, whatever happens.
 */
export async function onFixedDay(
  shop: TestTenant,
  at: string,
  test: (day: FixedDay) => Promise<void>,
): Promise<void> {
  const day = new FixedDay(shop, shop.locationId);
  // Every function's text in one question (one psql, not one each).
  const stored = JSON.parse(
    sqlValue(
      `select json_agg(pg_get_functiondef(n::regprocedure)) from unnest(array[${CLOCKED.map((n) => `'${n}'`).join(", ")}]) n;`,
    ),
  ) as string[];
  const swapped = stored.map((text) => `${swapClock(text)};`);
  // A statement that fails is undone alone, so a refusal can be looked at
  // and the day goes on; errors come with their SQLSTATE.
  await day.run("\\set ON_ERROR_ROLLBACK on\n\\set VERBOSITY verbose\nbegin;");
  try {
    await day.run(swapped.join("\n"));
    await day.clock(at);
    await test(day);
  } finally {
    await day.run(
      "rollback;\n\\set ON_ERROR_ROLLBACK off\n\\set VERBOSITY default",
    );
  }
}

// ------------------------------------------------------------------ real clock

/** The wall clock of `zone` at `now`: its hour, and its offset in minutes. */
function wall(zone: string, now: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(now)
      .map((p) => [p.type, Number(p.value)]),
  );
  const local = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return {
    hour: parts.hour,
    offset: Math.round(
      (local - Math.floor(now.getTime() / 1000) * 1000) / 60_000,
    ),
  };
}

/** From 9:00 to 15:00 there, and no clock change within a day either side. */
export function fitsMidday(zone: string, now: Date): boolean {
  const here = wall(zone, now);
  const day = 86_400_000;
  return (
    here.hour >= 9 &&
    here.hour < 15 &&
    [-day, day].every(
      (by) => wall(zone, new Date(now.getTime() + by)).offset === here.offset,
    )
  );
}

/** Real shops' zones first; then whole-hour zones that never change. */
const REAL_ZONES = [
  "Asia/Bangkok",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Asia/Kolkata",
  "Europe/Athens",
  "Europe/Paris",
  "America/Sao_Paulo",
  "America/New_York",
  "America/Los_Angeles",
  "Pacific/Auckland",
];
const FIXED_ZONES = Array.from({ length: 24 }, (_, i) => {
  // UTC-11 to UTC+12; the sign in an Etc name is the other way round.
  const offset = i - 11;
  return offset === 0
    ? "Etc/UTC"
    : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
});

/**
 * A zone in which it is between 9:00 and 15:00 now, on a day with no clock
 * change. There always is one: the fixed zones cover every hour.
 */
export function middayZone(
  now = new Date(),
  candidates: readonly string[] = REAL_ZONES,
): string {
  return [...candidates, ...FIXED_ZONES].find((z) => fitsMidday(z, now))!;
}
