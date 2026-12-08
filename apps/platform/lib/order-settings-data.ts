import "server-only";
import { createClient } from "@mango/db/platform-server";
import { exactlyOne } from "@mango/db/rows";
import {
  defaultNoShowWaitMinutes,
  defaultOrderSettings,
  staffPermissions,
  type OrderSettings,
  type StaffPermissions,
} from "./order-settings";

/**
 * The read of Settings › Orders (Phase 3 stage 10), as the signed-in
 * person under row-level security: the shop's row (every member reads its
 * order settings and permissions) and its pricing settings row (the swap
 * and leftover choices), which a shop that never saved Pricing and tax has
 * not got yet: it then works by the column defaults, shown as such.
 * Nothing here writes (lib/order-settings-save.ts).
 */
export async function getOrderSettings(tenantId: string): Promise<{
  /** The shop has a pricing settings row (a first save has not happened). */
  hasPricingRow: boolean;
  settings: OrderSettings;
  permissions: StaffPermissions;
}> {
  const supabase = await createClient();
  const [shop, pricing] = await Promise.all([
    exactlyOne(
      supabase
        .from("tenants")
        .select(
          `time_step_minutes, late_return_grace_minutes, no_show_wait_minutes, overdue_alert_days, overdue_customer_days, end_of_rental_email, archive_after_days, ${staffPermissions.join(", ")}`,
        )
        .eq("id", tenantId),
    ),
    supabase
      .from("pricing_settings")
      .select(
        "swap_options, swap_default, swap_keep_discount, leftover_options, leftover_default",
      )
      .eq("tenant_id", tenantId),
  ]);
  if (shop.error) throw shop.error;
  if (pricing.error) throw pricing.error;
  const row = shop.data as unknown as Record<string, unknown>;
  const p = (pricing.data[0] ?? {}) as Partial<OrderSettings>;
  return {
    hasPricingRow: pricing.data.length > 0,
    settings: {
      time_step_minutes:
        row.time_step_minutes as OrderSettings["time_step_minutes"],
      late_return_grace_minutes: row.late_return_grace_minutes as number,
      overdue_alert_days: row.overdue_alert_days as number[],
      overdue_customer_days: row.overdue_customer_days as number[],
      end_of_rental_email: row.end_of_rental_email as boolean,
      archive_after_days: row.archive_after_days as number,
      no_show_wait_minutes: (row.no_show_wait_minutes as number | undefined) ?? defaultNoShowWaitMinutes,
      swap_options: p.swap_options ?? defaultOrderSettings.swap_options,
      swap_default: p.swap_default ?? defaultOrderSettings.swap_default,
      swap_keep_discount:
        p.swap_keep_discount ?? defaultOrderSettings.swap_keep_discount,
      leftover_options:
        p.leftover_options ?? defaultOrderSettings.leftover_options,
      leftover_default:
        p.leftover_default ?? defaultOrderSettings.leftover_default,
    },
    permissions: Object.fromEntries(
      staffPermissions.map((key) => [key, row[key] === true]),
    ) as StaffPermissions,
  };
}
