import type { Database } from "@mango/db/database.types";

/** What the cash screens are given to show. */
export type Person = { id: string; name: string };

/** By the entry's id: what the preview's row does not carry. */
export type EntryDetails = Record<
  string,
  {
    category?: string;
    description?: string;
    paid_by?: string;
    note?: string | null;
  }
>;

export type VoidedEntry = {
  id: string;
  source: "expense" | "collection";
  amount: number;
  at: string;
  voided_at: string;
  voided_by: string;
  void_reason: string;
  category?: string;
  description?: string;
  paid_by?: string;
  collected_by?: string;
  note?: string | null;
};

/** A close as it was saved. */
export type CashClose = Omit<
  Database["platform"]["Tables"]["cash_closes"]["Row"],
  "tenant_id" | "location_id" | "idempotency_key" | "created_at"
>;
