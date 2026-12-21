import { isOrderTryAgain } from "./try-again";

/**
 * A typed odometer reading, through platform.record_odometer(): the only way
 * the app changes a vehicle's odometer besides the Details form's save
 * (platform.move_unit(), which goes through the same writer).
 *
 * The database is the judge: of who may record (owner, manager, staff,
 * mechanic), of whether the reading is lower than the one on record (it is
 * then saved only with `confirmLower`, as a correction), and of when the
 * reading was taken. Its lock timeout (6 seconds) and the API's statement
 * timeout are answered here as `try_again`, like a deadlock Postgres broke:
 * nothing was written and the same reading may be sent again.
 */

/** A signed-in member's client on the platform schema. */
export type OdometerDb = {
  rpc(
    fn: "record_odometer",
    args: {
      p_tenant_id: string;
      p_unit_id: string;
      p_km: number;
      p_confirm_lower?: boolean;
    },
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
};

export type OdometerAnswer =
  | { ok: true }
  | { ok: false; reason: "lower_reading"; currentKm: number }
  | { ok: false; reason: "not_allowed" | "try_again" | "failed" };

export async function recordOdometer(
  db: OdometerDb,
  tenantId: string,
  reading: { unitId: string; km: number; confirmLower: boolean },
): Promise<OdometerAnswer> {
  const { data, error } = await db.rpc("record_odometer", {
    p_tenant_id: tenantId,
    p_unit_id: reading.unitId,
    p_km: reading.km,
    // Sent only when the person was asked and said yes.
    ...(reading.confirmLower ? { p_confirm_lower: true } : {}),
  });
  if (error)
    return { ok: false, reason: isOrderTryAgain(error) ? "try_again" : "failed" };
  return odometerAnswer(data);
}

/** The answer of record_odometer(), or of move_unit() about its odometer. */
export function odometerAnswer(data: unknown): OdometerAnswer {
  const answer = (data ?? {}) as {
    ok?: unknown;
    reason?: unknown;
    current?: unknown;
  };
  if (answer.ok === true) return { ok: true };
  if (answer.reason === "lower_reading" && typeof answer.current === "number")
    return { ok: false, reason: "lower_reading", currentKm: answer.current };
  if (answer.reason === "not_allowed" || answer.reason === "try_again")
    return { ok: false, reason: answer.reason };
  return { ok: false, reason: "failed" };
}

/**
 * Whether the odometer box was edited: the text sent is not the text the
 * form was opened with. An untouched box is not a reading (a value shown in
 * miles would not even convert back to the same km).
 */
export function odometerEdited(typed: string, shown: string | null): boolean {
  return shown === null || typed.trim() !== shown.trim();
}
