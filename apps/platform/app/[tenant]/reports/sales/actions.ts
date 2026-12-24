"use server";

import { z } from "zod";
import { requireReports } from "@/lib/report-access";
import { isId, salesMethods } from "@/lib/report-query";
import { salesRows, type Read, type SalesPage } from "@/lib/sales-data";
import { isDay } from "@/lib/sales-period";

const day = z.string().refine(isDay);
const id = z.string().refine(isId);
const request = z.object({
  filters: z.strictObject({
    from: day,
    to: day,
    compare_from: day,
    compare_to: day,
    location_id: id.optional(),
    method: z.enum(salesMethods).optional(),
    recorded_by: id.optional(),
  }),
  // The time goes back as the text it came as; only its length is looked at.
  after: z.strictObject({ at: z.string().min(1).max(64), id }),
});

/** The list's next 50 rows, from where the last ones ended. */
export async function moreSales(
  slug: string,
  filters: unknown,
  after: unknown,
): Promise<Read<SalesPage>> {
  const { db, tenantId } = await requireReports(slug);
  const asked = request.safeParse({ filters, after });
  if (!asked.success) return { kind: "invalid" };
  return salesRows(db, tenantId, asked.data.filters, asked.data.after, 50);
}
