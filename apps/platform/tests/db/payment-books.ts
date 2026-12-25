/**
 * Shared by the payment-books tests (migration 20270101003760): the server's
 * secret, a shop's account at a provider, a payment page, an answer to "how
 * does this payment stand?", and what the books look like afterwards.
 *
 * THE SECRET. As file storage's tests: each file puts its own random secret in
 * slot 2 of platform_private.server_secrets and takes it out again, so it
 * never meets the value of a real site.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll } from "vitest";
import { newPretendWorld } from "@mango/payments/pretend";
import type { Answer, Hold, Payment, Refund, Standing } from "@mango/payments/types";
import { answerOf, callPublic, newSecret, sha256, type Called } from "./files";
import { anonClient, serviceClient, sql, sqlValue, type TestTenant } from "./helpers";
import { addCharge, brokenInvariants, makeOrder, money } from "./ledger";
import { minutes, vehicle } from "./order-status";

export const SECRET = newSecret();

export const putPaymentsSecret = (secret: string, slot: 1 | 2 = 2) =>
  sqlValue(
    `insert into platform_private.server_secrets (name, slot, secret_hash)
     values ('payments', ${slot}, decode('${sha256(secret)}', 'hex'))
     on conflict (name, slot) do update set secret_hash = excluded.secret_hash;`,
  );

/** Puts SECRET in slot 2 for the file, and takes it out at the end. */
export function withPaymentsSecret() {
  beforeAll(() => void putPaymentsSecret(SECRET));
  afterAll(
    () =>
      void sqlValue(
        `delete from platform_private.server_secrets where name = 'payments' and slot = 2;`,
      ),
  );
}

/** As our server calls: no person, the anon token, the secret. */
export const server = (
  fn: string,
  args: object = {},
  secret: string | null = SECRET,
): Promise<Called> => callPublic(anonClient(), fn, { p_secret: secret, ...args });

/** The shop's account, as the runbook sets it. Answers the account's id there. */
export function openAccount(
  shop: TestTenant,
  { provider = "pretend", live = false }: { provider?: string; live?: boolean } = {},
): string {
  const account = `acct_${randomBytes(8).toString("hex")}`;
  sqlValue(
    `select platform_private.set_payment_account('${shop.id}', '${provider}', '${account}', ${live});`,
  );
  return account;
}

export type Page = {
  page_id: string;
  tenant_id: string;
  order_id: string;
  provider: string;
  account: string;
  live: boolean;
  kind: "payment" | "hold";
  amount: number;
  currency: string;
  closes_at: string;
  provider_ref: string | null;
  state: string | null;
  asked_at: string;
};

export const pageInput = (orderId: string, more: object = {}) => ({
  order_id: orderId,
  kind: "payment",
  amount: 105000,
  currency: "THB",
  closes_at: minutes(31).toISOString(),
  ...more,
});

export async function startPage(
  shop: TestTenant,
  orderId: string,
  more: { kind?: "payment" | "hold"; amount?: number; currency?: string; closes_at?: string } = {},
): Promise<Page> {
  const answer = answerOf(
    await server("start_payment_page", {
      p_tenant_id: shop.id,
      p_page: pageInput(orderId, more),
    }),
  );
  if (!answer.ok) throw new Error(`start_payment_page: ${JSON.stringify(answer)}`);
  return answer as unknown as Page;
}

export const pageOf = async (pageId: string) =>
  answerOf(await server("payment_page", { p_page_id: pageId })) as unknown as Page;

// ------------------------------------------------------------------- answers
/** An ISO time `m` minutes from now (before now: negative). */
export const at = (m: number) => minutes(m).toISOString();

let numbers = 0;
export const newRef = (what: string) => `${what}_${randomBytes(5).toString("hex")}_${++numbers}`;

export const paid = (
  amount: number,
  more: Partial<Payment> = {},
): Payment => ({
  ref: newRef("pay"),
  amount,
  currency: "THB",
  method: "card",
  paidAt: at(-1),
  fromHold: false,
  leftToRefund: 0,
  refunds: [],
  disputes: [],
  ...more,
});

export const givenBack = (amount: number, more: Partial<Refund> = {}): Refund => ({
  ref: newRef("ref"),
  reference: null,
  amount,
  currency: "THB",
  state: "done",
  askedAt: at(-1),
  doneAt: at(-1),
  why: null,
  ...more,
});

export type Dispute = Payment["disputes"][number];
export const dispute = (amount: number, more: Partial<Dispute> = {}): Dispute => ({
  ref: newRef("dis"),
  state: "open",
  amount,
  currency: "THB",
  openedAt: at(-1),
  answerBy: at(7 * 24 * 60),
  withdrawn: { amount, at: at(-1) },
  returned: null,
  ...more,
});

export const held = (amount: number, more: Partial<Hold> = {}): Hold => ({
  ref: newRef("hold"),
  amount,
  currency: "THB",
  placedAt: at(-3),
  endsAt: at(7 * 24 * 60),
  taken: null,
  letGo: null,
  ...more,
});

const pageRefs = new Map<string, string>();

/** The provider's answer about `page`, paid when it has payments. */
export function standing(page: Page, more: Record<string, unknown> = {}): Standing {
  if (!pageRefs.has(page.page_id)) pageRefs.set(page.page_id, newRef("page"));
  const payments = (more.payments as Payment[] | undefined) ?? [];
  const hold = more.hold as Hold | null | undefined;
  return {
    ref: pageRefs.get(page.page_id)!,
    reference: page.page_id,
    account: page.account,
    live: page.live,
    kind: page.kind,
    state: hold
      ? hold.taken
        ? "taken"
        : hold.letGo
          ? hold.letGo.why === "ran_out"
            ? "ran_out"
            : "let_go"
          : "held"
      : payments.length > 0
        ? "paid"
        : "awaiting_customer",
    asked: { amount: page.amount, currency: page.currency },
    openedAt: at(-5),
    page: { address: null, closesAt: page.closes_at },
    lastRefusal: null,
    payments,
    hold: null,
    open: [],
    ...more,
  } as unknown as Standing;
}

export type Levelled = {
  ok: boolean;
  reason?: string;
  order_status?: string;
  state?: string | null;
  wrong?: string[];
  dropped?: boolean;
  written?: boolean;
};

/** "This is how payment X stands", asked for at `askedAt` (now, when left out). */
export async function level(
  page: Page,
  answer: Standing,
  askedAt?: string,
): Promise<Levelled> {
  return answerOf(
    await server("level_payment", {
      p_page_id: page.page_id,
      p_asked_at: askedAt ?? (await pageOf(page.page_id)).asked_at,
      p_standing: answer,
    }),
  ) as unknown as Levelled;
}

/** The same call as SQL text, for a session of its own. */
export const levelSql = (page: Page, answer: Standing, askedAt = "clock_timestamp()") =>
  `select public.level_payment('${SECRET}', '${page.page_id}', ${askedAt}, '${JSON.stringify(answer).replaceAll("'", "''")}'::jsonb);`;

/** The pretend provider, for one account, as our server would use it. */
export function pretend(account: string) {
  process.env.PAYMENTS_ENVIRONMENT ??= "test";
  const world = newPretendWorld();
  const payments = world.paymentsFor({ provider: "pretend", account });
  const good = (answer: Answer): Standing => {
    if (!answer.ok) throw new Error(`refused: ${answer.code}`);
    return answer.standing;
  };
  return {
    world,
    payments,
    good,
    ask: async (ref: string) => good(await payments.standing(ref)),
    /** The page our row is for, opened there and written here. */
    async open(page: Page): Promise<Standing> {
      const opened = good(
        await payments.openPage({
          key: page.page_id,
          reference: page.page_id,
          kind: page.kind,
          amount: page.amount,
          currency: page.currency,
          methods: page.kind === "hold" ? ["card"] : ["card", "promptpay"],
          closesAt: page.closes_at,
          title: "Booking K7Q4AB",
          returnTo: "https://shop.example/done",
          backTo: "https://shop.example/back",
          locale: "th",
        }),
      );
      await level(page, opened);
      return opened;
    },
  };
}

// --------------------------------------------------------------------- orders
/** A booked order with one charge of `total`. */
export async function booked(shop: TestTenant, total = 1_050_000): Promise<string> {
  const orderId = await makeOrder(shop);
  if (total !== 0) await addCharge(shop, orderId, { total });
  return orderId;
}

/** Tomorrow for a day, both ends from one reading of the clock. */
function nextDay(): [Date, Date] {
  const now = Date.now();
  return [minutes(24 * 60, now), minutes(48 * 60, now)];
}

/** An online order held for a customer who is about to pay (the booking page). */
export async function onlineHold(
  shop: TestTenant,
  charge = 1_050_000,
  bike?: { id: string },
  [starts, ends]: [Date, Date] = nextDay(),
): Promise<{ orderId: string; bikeId: string }> {
  const service = serviceClient();
  const product = bike ?? (await vehicle(shop));
  const person = await service
    .from("customers")
    .insert({ tenant_id: shop.id, full_name: "Online", email: "online@example.test" })
    .select("id");
  if (person.error) throw new Error(person.error.message);
  const from = starts.toISOString();
  const to = ends.toISOString();
  const { data, error } = await service.rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "booking_page",
      mode: "instant",
      action: "hold",
      customer_id: person.data[0].id,
      lines: [
        { product_id: product.id, location_id: shop.locationId, starts_at: from, ends_at: to, quantity: 1 },
      ],
      charges: [
        {
          kind: "booking",
          priced_at: new Date().toISOString(),
          total: charge,
          tax_total: 0,
          rate_groups: [],
          snapshot: { non_taxable: charge },
          lines: [
            {
              rental: 0,
              kind: "period",
              product_id: product.id,
              product_type: "vehicle",
              period_start: from,
              period_end: to,
              amount: charge,
            },
          ],
        },
      ],
    } as never,
  });
  if (error) throw new Error(error.message);
  const made = data as unknown as { ok: boolean; order_id: string };
  if (!made.ok) throw new Error(JSON.stringify(made));
  holdFor(made.order_id, 45);
  return { orderId: made.order_id, bikeId: product.id };
}

/** The order's hold ends in `m` minutes: a page is open for 31, and ten more must be left. */
export const holdFor = (orderId: string, m: number) =>
  sqlValue(`
    update platform.orders set hold_expires_at = now() + interval '${m} minutes' where id = '${orderId}';
    update platform.reservations set hold_expires_at = now() + interval '${m} minutes'
      where booking_id = '${orderId}' and state = 'held';`);

/** While `run` goes, the ledger refuses this order's rows of `kind`, as it refuses with an error. */
export async function refusing(orderId: string, kind: string, run: () => Promise<void>) {
  sqlValue(`create function platform_private.test_refuse_kind() returns trigger language plpgsql as
    $$ begin if new.order_id = '${orderId}' and new.kind = '${kind}' then raise exception 'test_refused'; end if; return new; end $$;
    create trigger test_refuse_kind before insert on platform.payments
    for each row execute function platform_private.test_refuse_kind();`);
  try {
    await run();
  } finally {
    sqlValue(
      `drop trigger test_refuse_kind on platform.payments; drop function platform_private.test_refuse_kind();`,
    );
  }
}

/** The order's hold ended `ago` minutes ago, on the page's row too. */
export const holdEnded = (orderId: string, ago = 1) =>
  sqlValue(`
    update platform.orders set hold_expires_at = now() - interval '${ago} minutes' where id = '${orderId}';
    update platform.reservations set hold_expires_at = now() - interval '${ago} minutes'
      where booking_id = '${orderId}' and state = 'held';
    update platform_private.payment_pages set held_until = now() - interval '${ago} minutes'
      where order_id = '${orderId}';`);

// ------------------------------------------------------------------- pictures
export type Line = { what: string; ref: string; amount: number | null; settled: boolean };

const json = <T>(query: string): T => {
  const { out, failed } = sql(query);
  if (failed) throw new Error(failed);
  return JSON.parse(out) as T;
};

/** The order's rows in the ledger, by kind and number: [kind, amount, number, method, source]. */
export const rowsOf = (orderId: string) =>
  json<[string, number, string | null, string | null, string][]>(`
    select coalesce(jsonb_agg(jsonb_build_array(p.kind, p.amount, p.provider_ref, p.method, p.source)
      order by p.kind collate "C", p.provider_ref collate "C", p.amount), '[]')
    from platform.payments p where p.order_id = '${orderId}' and p.kind <> 'credit_applied';`);

/** Only what and how much: [["payment", 105000]]. */
export const sumsOf = (orderId: string) =>
  rowsOf(orderId).map(([kind, amount]) => [kind, amount]);

export const linesOf = (orderId: string) =>
  json<Line[]>(`
    select coalesce(jsonb_agg(jsonb_build_object('what', l.what, 'ref', l.ref, 'amount', l.amount,
      'settled', l.settled_at is not null) order by l.what collate "C", l.ref collate "C"), '[]')
    from platform.payment_red_lines l where l.order_id = '${orderId}';`);

export const redLines = (orderId: string) => linesOf(orderId).map((l) => l.what);

export const statusOf = (orderId: string) =>
  sqlValue(`select status from platform.orders where id = '${orderId}';`);

/** Everything that must be the same whatever the order the answers came in. */
export async function picture(shop: TestTenant, orderId: string) {
  const { balance, open, credit, paid: got, deposit_held, holds_open } = await money(shop, orderId);
  return {
    rows: rowsOf(orderId),
    lines: linesOf(orderId),
    status: statusOf(orderId),
    money: { balance, open, credit, paid: got, deposit_held, holds_open },
    broken: brokenInvariants(shop),
  };
}

/** Every order of `items`. */
export function orders<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}
