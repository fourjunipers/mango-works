import { onlineBookingErrorKey, readOnlineBookingForm } from "./online-booking";

/**
 * Saving Settings › Online booking through platform.save_online_booking(),
 * its one caller: everything on the screen together, or nothing. The
 * database is the judge of who may.
 */
export type OnlineBookingDb = {
  rpc(
    fn: "save_online_booking",
    args: { p_tenant_id: string; p_settings: unknown },
  ): PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
};

export async function saveOnlineBooking(
  db: OnlineBookingDb,
  tenantId: string,
  get: (name: string) => string,
  locations: readonly { id: string }[],
  open: boolean,
): Promise<{ ok: true } | { ok: false; errors: Record<string, string> }> {
  const form = readOnlineBookingForm(get, locations, open);
  if (!form.ok) return form;
  const { error } = await db.rpc("save_online_booking", {
    p_tenant_id: tenantId,
    p_settings: form.payload,
  });
  return error ? { ok: false, errors: { form: onlineBookingErrorKey(error) } } : { ok: true };
}
