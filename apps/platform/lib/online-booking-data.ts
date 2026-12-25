import "server-only";
import { createClient } from "@mango/db/platform-server";
import { atMostOne } from "@mango/db/rows";
import { getBookingRules } from "./booking-rules-data";
import type { OnlineBookingRead } from "./online-booking";

/**
 * The read of Settings › Online booking, as the signed-in person (owners and
 * managers, by RLS). No row yet: the page was never switched on.
 */
export async function getOnlineBooking(tenantId: string): Promise<OnlineBookingRead> {
  const supabase = await createClient();
  const [rules, settings] = await Promise.all([
    getBookingRules(tenantId),
    atMostOne(
      supabase.from("online_booking_settings").select("enabled, cancel_text").eq("tenant_id", tenantId),
    ),
  ]);
  if (settings.error) throw settings.error;
  return {
    enabled: settings.data?.enabled ?? false,
    cancel_text: settings.data?.cancel_text ?? null,
    time_between_minutes: rules.shop.buffer_after_minutes,
    locations: rules.locations,
  };
}
