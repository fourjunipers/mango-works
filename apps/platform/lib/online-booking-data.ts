import "server-only";
import { createClient } from "@mango/db/platform-server";
import { atMostOne } from "@mango/db/rows";
import { getBookingRules } from "./booking-rules-data";
import type { OnlineBookingRead } from "./online-booking";
import { paymentEngine } from "./payments/engine";

/**
 * The read of Settings › Online booking, as the signed-in person (owners and
 * managers, by RLS). No row yet: the page was never switched on.
 */
export async function getOnlineBooking(tenantId: string): Promise<OnlineBookingRead> {
  const supabase = await createClient();
  const [rules, settings, account] = await Promise.all([
    getBookingRules(tenantId),
    atMostOne(
      supabase.from("online_booking_settings").select("enabled, cancel_text, pay_now, pay_share_bp").eq("tenant_id", tenantId),
    ),
    supabase.rpc("can_take_payments", { p_tenant_id: tenantId }),
  ]);
  if (settings.error) throw settings.error;
  if (account.error) throw account.error;
  return {
    enabled: settings.data?.enabled ?? false,
    cancel_text: settings.data?.cancel_text ?? null,
    pay: {
      pay_now: settings.data?.pay_now ?? "nothing",
      pay_share_bp: settings.data?.pay_share_bp ?? null,
      // The shop has an account, and this site is set up to use it.
      can_pay: account.data === true && paymentEngine() !== null,
    },
    time_between_minutes: rules.shop.buffer_after_minutes,
    locations: rules.locations,
  };
}
