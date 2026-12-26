import "server-only";
import { cache } from "react";
import { getTranslations } from "next-intl/server";
import type { Database } from "@mango/db/database.types";
import { allPages } from "@mango/db/paged";
import { createClient } from "@mango/db/platform-server";
import { atMostOne } from "@mango/db/rows";
import type {
  CashPreview,
  CashRow,
  MovementKey,
  PreviewRead,
} from "./cash-close";
import type { CashClose, EntryDetails, Person, VoidedEntry } from "./cash-view";
import { asCashDb, isNotThere, readPreview } from "./cash-save";
import type { EntryKind } from "./cash-requests";
import { compareMembers, memberName } from "./member-name";
import { fromLocalInput } from "./shop-time";

/**
 * The Cash page's reads, as the signed-in member: RLS gives owners, managers
 * and staff their own shop's rows and nobody else any.
 */
export const getPreview = cache(
  async (tenantId: string, locationId: string): Promise<PreviewRead> =>
    readPreview(asCashDb(await createClient()), tenantId, locationId),
);

/** The team, for "who" and for the two lists of people (the rule of lib/member-name.ts). */
export async function getPeople(tenantId: string): Promise<Person[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("tenant_members", {
    p_tenant_id: tenantId,
  });
  if (error) throw error;
  const t = await getTranslations("Team");
  return [...data]
    .sort(compareMembers)
    .map((m) => ({ id: m.user_id, name: memberName(m) ?? t("noName") }));
}

const CHUNK = 100;
function chunks(ids: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(ids.slice(i, i + CHUNK));
  return out;
}

/** What each expense was for, and each collection's note. */
export async function getDetails(rows: CashRow[]): Promise<EntryDetails> {
  const supabase = await createClient();
  const of = (source: CashRow["source"]) =>
    chunks(rows.filter((r) => r.source === source).map((r) => r.id));
  const [expenses, collections] = await Promise.all([
    Promise.all(
      of("expense").map((ids) =>
        allPages((from, to) =>
          supabase
            .from("cash_expenses")
            .select("id, category, description, paid_by", { count: "exact" })
            .in("id", ids)
            .order("id")
            .range(from, to),
        ),
      ),
    ),
    Promise.all(
      of("collection").map((ids) =>
        allPages((from, to) =>
          supabase
            .from("cash_collections")
            .select("id, note", { count: "exact" })
            .in("id", ids)
            .order("id")
            .range(from, to),
        ),
      ),
    ),
  ]);
  return Object.fromEntries([
    ...expenses.flat().map(({ id, ...rest }) => [id, rest] as const),
    ...collections.flat().map(({ id, ...rest }) => [id, rest] as const),
  ]);
}

/** Entries voided since the shop's day began: shown, counted in nothing. */
export async function getVoidedToday(
  tenantId: string,
  locationId: string,
  preview: Pick<CashPreview, "today" | "timezone">,
): Promise<VoidedEntry[]> {
  const supabase = await createClient();
  const start = fromLocalInput(`${preview.today}T00:00`, preview.timezone);
  // A zone whose clocks skip midnight: the last 24 hours instead.
  const since = (start ?? new Date(Date.now() - 86_400_000)).toISOString();
  const [expenses, collections] = await Promise.all([
    allPages((from, to) =>
      supabase
        .from("cash_expenses")
        .select(
          "id, amount, at, voided_at, voided_by, void_reason, category, description, paid_by",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("location_id", locationId)
        .gte("voided_at", since)
        .order("id")
        .range(from, to),
    ),
    allPages((from, to) =>
      supabase
        .from("cash_collections")
        .select(
          "id, amount, at, voided_at, voided_by, void_reason, collected_by, note",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("location_id", locationId)
        .gte("voided_at", since)
        .order("id")
        .range(from, to),
    ),
  ]);
  return [
    ...expenses.map((e) => ({ ...e, source: "expense" as const })),
    ...collections.map((c) => ({ ...c, source: "collection" as const })),
  ].sort((a, b) => a.voided_at!.localeCompare(b.voided_at!)) as VoidedEntry[];
}

/** Whether a record that was there already has been voided since. */
export async function isEntryVoided(
  tenantId: string,
  kind: EntryKind,
  id: string,
): Promise<boolean> {
  const supabase = await createClient();
  const table = kind === "expense" ? "cash_expenses" : "cash_collections";
  const { data, error } = await atMostOne(
    supabase
      .from(table)
      .select("voided_at")
      .eq("tenant_id", tenantId)
      .eq("id", id),
  );
  // It was recorded: a failed second look must not turn that into an error.
  return !error && !!data?.voided_at;
}

const closeColumns =
  "id, location_id, business_date, timezone, currency, opening_float, float_carried, cash_in, cash_refunds, cash_paid_out, cash_collected, deposit_cash_in, deposit_cash_out, expected_cash, counted_cash, difference, cash_removed, cash_removed_before, note, closed_by, at, status, reopened_at, reopened_by, reopen_reason";

export const CLOSES_PER_PAGE = 30;

/** Past closes, newest first; null before the migrations. */
export async function getCloses(
  tenantId: string,
  locationId: string,
  before: string | null,
): Promise<{ closes: CashClose[]; older: string | null } | null> {
  const supabase = await createClient();
  let read = supabase
    .from("cash_closes")
    .select(closeColumns)
    .eq("tenant_id", tenantId)
    .eq("location_id", locationId)
    .order("at", { ascending: false })
    .order("id", { ascending: false })
    .limit(CLOSES_PER_PAGE + 1);
  if (before) read = read.lt("at", before);
  const { data, error } = await read;
  if (isNotThere(error)) return null;
  if (error) throw error;
  const closes = data.slice(0, CLOSES_PER_PAGE);
  return {
    closes,
    older: data.length > CLOSES_PER_PAGE ? closes[closes.length - 1].at : null,
  };
}

type Item = Pick<
  Database["platform"]["Tables"]["cash_close_items"]["Row"],
  "id" | "business_date" | "bucket" | "amount" | "late"
> & {
  payments: {
    id: string;
    typed_wrong: boolean;
    received_at: string;
    recorded_by: string | null;
    order_id: string;
    orders: { number: number | null } | null;
  } | null;
  cash_expenses: {
    id: string;
    at: string;
    recorded_by: string;
    category: string;
    description: string;
    paid_by: string;
  } | null;
  cash_collections: {
    id: string;
    at: string;
    recorded_by: string;
    collected_by: string;
    note: string | null;
  } | null;
};

/**
 * One close as it was saved: its own figures, and the items it counted.
 * Never cash_close_preview() and never the ledger worked out again; the
 * payment, expense or collection behind an item only says when and who.
 */
export async function getClose(
  tenantId: string,
  closeId: string,
): Promise<{
  close: CashClose & { location_id: string };
  rows: CashRow[];
  details: EntryDetails;
} | null> {
  const supabase = await createClient();
  const { data: close, error } = await atMostOne(
    supabase
      .from("cash_closes")
      .select(closeColumns)
      .eq("tenant_id", tenantId)
      .eq("id", closeId),
  );
  if (isNotThere(error)) return null;
  if (error) throw error;
  if (!close) return null;
  const items = (await allPages((from, to) =>
    supabase
      .from("cash_close_items")
      .select(
        "id, business_date, bucket, amount, late, payments(id, typed_wrong, received_at, recorded_by, order_id, orders(number)), cash_expenses(id, at, recorded_by, category, description, paid_by), cash_collections(id, at, recorded_by, collected_by, note)",
        { count: "exact" },
      )
      .eq("tenant_id", tenantId)
      .eq("close_id", closeId)
      .order("id")
      .range(from, to),
  )) as unknown as Item[];
  const details: EntryDetails = {};
  const rows = items.map((item): CashRow => {
    const base = {
      business_date: item.business_date,
      bucket: item.bucket as MovementKey,
      amount: item.amount,
      late: item.late,
      order_id: null,
      order_number: null,
      collected_by: null,
    };
    const { payments: p, cash_expenses: e, cash_collections: c } = item;
    if (e) {
      details[e.id] = {
        category: e.category,
        description: e.description,
        paid_by: e.paid_by,
      };
      return {
        ...base,
        source: "expense",
        id: e.id,
        at: e.at,
        who: e.recorded_by,
      };
    }
    if (c) {
      details[c.id] = { note: c.note };
      return {
        ...base,
        source: "collection",
        id: c.id,
        at: c.at,
        who: c.recorded_by,
        collected_by: c.collected_by,
      };
    }
    return {
      ...base,
      source: "payment",
      id: p?.id ?? item.id,
      at: p?.received_at ?? close.at,
      who: p?.recorded_by ?? null,
      order_id: p?.order_id ?? null,
      order_number: p?.orders?.number ?? null,
      undone: p?.typed_wrong,
    };
  });
  rows.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  return { close, rows, details };
}
