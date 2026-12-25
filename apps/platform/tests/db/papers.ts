/**
 * Shared by the papers tests (part 1.2; migration 20270101003220): switching
 * papers on, reading a shop's papers, and the two checks of
 * documents-and-emails.md §3.
 */
import { shopTextProblems } from "../../lib/papers/shop-texts";
import { type Db, serviceClient, sqlValue, type TestTenant } from "./helpers";
import type { Called } from "./ledger";

export const BANGKOK = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};

/** The seller's details a shop needs before papers can be switched on. */
export const SELLER = {
  legal_name: "Bangkok Scooter Rental Co., Ltd.",
  address: "99 Sukhumvit Road, Khlong Toei, Bangkok 10110",
  tax_id: "0105558000001",
  branch: "head_office",
};

/**
 * The one place that decides whether a shop may switch papers on
 * (platform_private.papers_switch_open): closed for every shop until Korn's
 * answers are in. A test opens it for its own shop, as the database's owner.
 */
export const openSwitch = (tenant: TestTenant) =>
  sqlValue(`
    insert into platform_private.papers_switch_open (tenant_id)
    values ('${tenant.id}') on conflict do nothing;
  `);

export async function saveSettings(
  db: Db,
  tenant: TestTenant,
  settings: Record<string, unknown>,
): Promise<Called> {
  const { data, error } = await db.rpc(
    "save_document_settings" as never,
    { p_tenant_id: tenant.id, p_settings: settings } as never,
  );
  return { data: data as Called["data"], error };
}

/**
 * What Settings, Documents will do with a footer: the owner saves it, our
 * server measures it with the code that draws it (shopTextProblems()) and,
 * only if nothing is wrong, tells the database that this very text fits
 * (platform.mark_footer_measured()). Answers what the measuring found.
 */
export async function saveFooter(
  tenant: TestTenant,
  footer: string | null,
): Promise<{ saved: Called["data"]; problems: string[]; marked: unknown }> {
  const saved = await saveSettings(tenant.members.owner.db, tenant, { footer });
  if (saved.error) throw new Error(saved.error.message);
  if (!saved.data?.ok || footer === null)
    return { saved: saved.data, problems: [], marked: null };
  const problems = shopTextProblems({ footer, how_to_pay: null }).map(
    (p) => p.problem,
  );
  if (problems.length > 0) return { saved: saved.data, problems, marked: null };
  return { saved: saved.data, problems, marked: await markFooter(footer, tenant) };
}

/** platform.mark_footer_measured(), as our server. */
export async function markFooter(footer: string, tenant: TestTenant, db: Db = serviceClient()) {
  const { data, error } = await db.rpc(
    "mark_footer_measured" as never,
    { p_tenant_id: tenant.id, p_footer: footer } as never,
  );
  return error ? { error: error.code } : data;
}

/** Papers on, as the shop's owner. Throws when it is refused. */
export async function switchOn(
  tenant: TestTenant,
  { registered = true }: { registered?: boolean } = {},
) {
  openSwitch(tenant);
  const called = await saveSettings(tenant.members.owner.db, tenant, {
    ...SELLER,
    vat_registered: registered,
    switch_on: true,
  });
  if (called.error) throw new Error(called.error.message);
  if (!called.data?.ok)
    throw new Error(`Not switched on: ${JSON.stringify(called.data)}`);
}

export type Rate = {
  rate_bp: number | null;
  gross: number;
  net: number;
  vat: number;
};

/** A line of a paper, as lib/papers/content.ts says. */
export type PaperLine = {
  kind: "charge" | "advance" | "returned" | "deposit";
  charge: string | null;
  title: string | null;
  plate: string | null;
  starts: string | null;
  ends: string | null;
  quantity: number | null;
  list_price: number | null;
  discount: number | null;
  amount: number;
  rates: (number | null)[];
};

export type Paper = {
  id: string;
  order_id: string;
  customer_id: string | null;
  payment_id: string | null;
  kind: string;
  year: number;
  number: number;
  code: string;
  doc_date: string;
  currency: string;
  currency_exponent: number;
  total: number;
  status: string;
  corrects_document_id: string | null;
  replaces_document_id: string | null;
  created_by: string | null;
  /** The frozen content: PaperContent of lib/papers/content.ts. */
  content: {
    language: string;
    seller: Record<string, unknown>;
    buyer: Record<string, unknown>;
    order: Record<string, unknown>;
    payment: Record<string, unknown>;
    lines: PaperLine[];
    rate_groups: Rate[];
    prices_include_vat: boolean;
    corrects: {
      number: string;
      date: string;
      figures: { original: number; right: number; difference: number } | null;
      earlier: string[];
      invoice_left: { rate_bp: number | null; net: number; vat: number }[] | null;
    } | null;
    reason: string | null;
    reason_typed: string | null;
    deposit_slip_numbers: { number: string; amount: number | null }[] | null;
    deposit_held_after: number | null;
    deposit_return: {
      taken: number;
      kept: { charge: string | null; title: string | null; amount: number }[];
      returned_earlier: number;
    } | null;
    bill: null;
    agreement: null;
  };
};

/** The VAT on a paper: its rate groups'. */
export const vatOf = (p: Paper) =>
  p.content.rate_groups.reduce((sum, g) => sum + g.vat, 0);

const read = async (column: string, value: string): Promise<Paper[]> => {
  const { data, error } = await serviceClient()
    .from("documents" as never)
    .select("*")
    .eq(column, value)
    .order("created_at")
    .order("kind")
    .order("number");
  if (error) throw new Error(error.message);
  // Papers of one transaction: money in before money out, as they were made.
  const out = (p: Paper) => (["CN", "RF", "DR"].includes(p.kind) ? 1 : 0);
  return (data as unknown as (Paper & { created_at: string })[]).sort(
    (a, b) =>
      a.created_at.localeCompare(b.created_at) ||
      out(a) - out(b) ||
      a.number - b.number,
  );
};

/** The order's papers, oldest first. */
export const papers = (orderId: string) => read("order_id", orderId);

/** Every paper of the shop. */
export const shopPapers = (tenant: TestTenant) => read("tenant_id", tenant.id);

/** The one paper of a payment row; throws when there is none or two. */
export async function paperOf(paymentId: string): Promise<Paper> {
  const found = await read("payment_id", paymentId);
  if (found.length !== 1)
    throw new Error(`${found.length} papers for payment ${paymentId}`);
  return found[0];
}

export const papersOf = (paymentId: string) => read("payment_id", paymentId);

/** A paper's figures as the plan's table prints them. */
export const figures = (p: Paper) => ({
  kind: p.kind,
  total: p.total,
  before_vat: p.total - vatOf(p),
  vat: vatOf(p),
});

export type OrderDocuments = {
  ok: boolean;
  reason?: string;
  on?: boolean;
  no_papers?: string | null;
  buyer?: Record<string, unknown>;
  documents?: {
    document_id: string;
    kind: string;
    code: string;
    total: number;
    status: string;
    payment_id: string | null;
    look: boolean;
  }[];
  payments?: {
    payment_id: string;
    paper: string;
    kind: string | null;
    document_id: string | null;
    code: string | null;
  }[];
};

export async function orderDocuments(
  db: Db,
  tenant: TestTenant,
  orderId: string,
): Promise<OrderDocuments> {
  const { data, error } = await db.rpc(
    "order_documents" as never,
    { p_tenant_id: tenant.id, p_order_id: orderId } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as OrderDocuments;
}

export type PapersList = {
  ok: boolean;
  reason?: string;
  on?: boolean;
  documents?: { document_id: string; code: string; kind: string }[];
  missing?: { payment_id: string; order_id: string; kind: string }[];
  look?: { payment_id: string }[];
  next?: unknown;
};

export async function papersList(
  db: Db,
  tenant: TestTenant,
  filters: Record<string, unknown> = {},
): Promise<PapersList> {
  const { data, error } = await db.rpc(
    "papers_list" as never,
    { p_tenant_id: tenant.id, p_filters: filters } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as PapersList;
}

export async function makeMissing(
  db: Db,
  tenant: TestTenant,
  paymentId: string,
): Promise<Called> {
  const { data, error } = await db.rpc(
    "make_missing_paper" as never,
    { p_tenant_id: tenant.id, p_payment_id: paymentId } as never,
  );
  return { data: data as Called["data"], error };
}

/**
 * The two checks of §3, over the whole shop, for what was recorded since
 * papers were switched on. Answers what is broken, one line each: nothing,
 * when both hold.
 *
 *   1. receipts and tax invoices - credit notes and refund receipts
 *        = Paid + credit written off - tax withheld
 *   2. deposit slips - return slips = deposit held + deposit kept
 *
 * It also checks what the trigger promises of every paper: its total is its
 * payment's amount, its VAT the payment's stored rate groups, its lines add
 * up to its total, and each series runs without a gap or a double.
 */
export function brokenChecks(tenant: TestTenant): string[] {
  const t = `'${tenant.id}'`;
  const out = sqlValue(`
    with docs as (
      -- Left out: the paper of a payment that was undone (Undo payment
      -- cancels it; its two rows add up to nothing).
      select d.* from platform.documents d
      where d.tenant_id = ${t} and d.status = 'issued'
        and not exists (
          select 1 from platform.payments u
          where u.refunds_payment_id = d.payment_id and u.kind = 'refund' and u.typed_wrong)
    ),
    o as (
      select x.id,
        (platform_private.order_money_core(${t}, x.id) ->> 'paid')::bigint as paid,
        (platform_private.order_money_core(${t}, x.id) ->> 'deposit_held')::bigint as held,
        coalesce((
          select sum(p.amount) from platform.payments p
          where p.order_id = x.id and p.kind = 'credit_write_off'
            and not exists (
              select 1 from platform.payments v
              where v.kind = 'reversal' and v.reverses_payment_id = p.id)), 0) as written_off,
        coalesce((
          select sum(p.amount) from platform.payments p
          where p.order_id = x.id and p.kind = 'withholding'), 0) as withheld,
        coalesce((
          select sum(c.amount) from platform.payments c
          join platform.payments s on s.id = c.deposit_source_id
          where c.order_id = x.id and c.kind = 'deposit_capture'
            and s.kind = 'deposit_in'), 0) as kept,
        coalesce((
          select sum(case when d.kind in ('TI', 'RC') then d.total else -d.total end)
          from docs d where d.order_id = x.id and d.kind in ('TI', 'RC', 'CN', 'RF')), 0)
          as sale_papers,
        coalesce((
          select sum(case when d.kind = 'DP' then d.total else -d.total end)
          from docs d where d.order_id = x.id and d.kind in ('DP', 'DR')), 0)
          as deposit_papers
      from platform.orders x
      where x.tenant_id = ${t}
    )
    select 'check 1, order ' || id || ': papers ' || sale_papers || ', paid ' || paid
      || ' + written off ' || written_off || ' - withheld ' || withheld
    from o where sale_papers <> paid + written_off - withheld
    union all
    select 'check 2, order ' || id || ': slips ' || deposit_papers || ', held ' || held
      || ' + kept ' || kept
    from o where deposit_papers <> held + kept
    union all
    select 'total is not the payment''s amount: ' || d.code
    from platform.documents d join platform.payments p on p.id = d.payment_id
    where d.tenant_id = ${t} and d.total <> p.amount
    union all
    select 'VAT is not the payment''s: ' || d.code
    from platform.documents d join platform.payments p on p.id = d.payment_id
    where d.tenant_id = ${t}
      and platform_private.paper_vat(d.content) <> coalesce((
        select sum((g.value ->> 'vat')::bigint)
        from jsonb_array_elements(coalesce(p.rate_groups, '[]'::jsonb)) g(value)), 0)
    union all
    select 'lines do not add up to the total: ' || d.code
    from platform.documents d
    where d.tenant_id = ${t} and d.kind in ('TI', 'RC', 'CN', 'RF')
      and d.total <> coalesce((
        select sum((l.value ->> 'amount')::bigint)
        from jsonb_array_elements(d.content -> 'lines') l(value)), 0)
    union all
    select 'a gap or a double in ' || s.kind || ' ' || s.year
    from (
      select d.kind, d.year, count(*) as n, min(d.number) as first, max(d.number) as last,
        count(distinct d.number) as different
      from platform.documents d where d.tenant_id = ${t}
      group by d.kind, d.year
    ) s
    where s.n <> s.different or s.last - s.first + 1 <> s.n
    union all
    select 'the counter of ' || c.kind || ' ' || c.year || ' is not one past its last paper'
    from platform.document_counters c
    where c.tenant_id = ${t}
      and c.next_number <> coalesce((
        select max(d.number) + 1 from platform.documents d
        where d.tenant_id = ${t} and d.kind = c.kind and d.year = c.year), c.next_number);
  `);
  return out === "" ? [] : out.split("\n");
}

/** A series' next number, or null when the series has not begun. */
export function nextNumber(
  tenant: TestTenant,
  kind: string,
  year: number,
): number | null {
  const out = sqlValue(`
    select next_number from platform.document_counters
    where tenant_id = '${tenant.id}' and kind = '${kind}' and year = ${year};
  `);
  return out === "" ? null : Number(out);
}

// ------------------------------------------------ the buyer (part 1.3, 20270101003230)

export type BuyerTexts = {
  name: string | null;
  address: string | null;
  tax_id: string | null;
  branch: string | null;
};

/** A company as staff type it, and as `paper_to` answers it. */
export const COMPANY: BuyerTexts = {
  name: "Example Travel Co., Ltd.",
  address: "1 Example Road, Bang Rak, Bangkok 10500",
  tax_id: "0105559000002",
  branch: "head_office",
};

/** The same company as a paper holds it (PaperContent's buyer). */
export const COMPANY_ON_PAPER = {
  ...COMPANY,
  branch: { type: "head_office" },
  nationality: null,
  passport_encrypted: null,
};

const rpc = async (db: Db, fn: string, args: Record<string, unknown>): Promise<Called> => {
  const { data, error } = await db.rpc(fn as never, args as never);
  return { data: data as Called["data"], error };
};

export const orderBuyer = (db: Db, tenant: TestTenant, orderId: string) =>
  rpc(db, "order_buyer", { p_tenant_id: tenant.id, p_order_id: orderId });

/** platform.save_order_buyer(), for the customer the order has now unless said. */
export async function saveBuyer(
  db: Db,
  tenant: TestTenant,
  orderId: string,
  buyer: Record<string, unknown>,
): Promise<Called> {
  const customer_id =
    sqlValue(`select customer_id from platform.orders where id = '${orderId}';`) || null;
  return rpc(db, "save_order_buyer", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_buyer: { customer_id, ...buyer },
  });
}

/** platform.reissue_document() with exactly this request. */
export const reissueWith = (
  db: Db,
  tenant: TestTenant,
  documentId: string,
  request: Record<string, unknown>,
) =>
  rpc(db, "reissue_document", {
    p_tenant_id: tenant.id,
    p_document_id: documentId,
    p_request: request,
  });

/** "Make the paper again" as the screen does it: for the buyer it just read. */
export async function reissue(
  db: Db,
  tenant: TestTenant,
  paper: Pick<Paper, "id" | "order_id">,
  more: Record<string, unknown> = {},
): Promise<Called> {
  const read = await orderBuyer(tenant.members.owner.db, tenant, paper.order_id);
  if (read.error || !read.data?.ok)
    throw new Error(`No buyer read: ${JSON.stringify(read.error ?? read.data)}`);
  return reissueWith(db, tenant, paper.id, { buyer: read.data.paper_to, ...more });
}

export const markPrinted = (
  db: Db,
  tenant: TestTenant,
  documentId: string,
  originalAgain = false,
) =>
  rpc(db, "mark_printed", {
    p_tenant_id: tenant.id,
    p_document_id: documentId,
    p_original_again: originalAgain,
  });

/** The buyer row as stored: name|address|tax_id|branch|withholds|customer, or "" when there is none. */
export const buyerRow = (orderId: string) =>
  sqlValue(
    `select concat_ws('|', coalesce(name, '-'), coalesce(address, '-'), coalesce(tax_id, '-'), coalesce(branch, '-'), withholds_tax, coalesce(customer_id::text, '-')) from platform.order_buyers where order_id = '${orderId}';`,
  );
