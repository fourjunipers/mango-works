import type { CareReason } from "./care-save";
import { raisedReason, type DbError } from "./db-errors";
import type { DistanceUnit } from "./distance";
import { showsSame } from "./job-form";
import { isOrderTryAgain } from "./try-again";

/**
 * The job functions (fleet care 5b, issue 337): platform.log_job(),
 * open_job(), save_job(), close_job() and void_job(). The database judges;
 * its answers become reasons, said in words on the screen
 * ("FleetJobs.refusal"). The same call sent twice is answered with the first
 * job (`repeat`): saved, not an error.
 */

/** The reasons these functions raise, each with its code. */
export const JOB_REASONS = {
  unit_not_found: ["P0001"],
  job_not_found: ["P0001"],
  task_not_found: ["P0001"],
  task_archived: ["P0001"],
  date_in_future: ["P0001"],
  not_a_vehicle: ["22023", "P0001"],
  invalid_request: ["22023"],
} as const;

/** What they answer, with nothing written. */
const ANSWERED = [
  "not_allowed",
  "costs_off",
  "cost_not_allowed",
  "key_reused",
  "unit_not_in_fleet",
  "invalid_person",
  "nothing_done",
  "hold_until_past",
  "unit_taken",
  "lower_reading",
  "above_later_reading",
  "above_odometer",
  "history_job",
  "not_open",
  "stale",
  "job_void",
  "already_void",
  "try_again",
] as const;

export type JobReason =
  | (typeof ANSWERED)[number]
  | Exclude<keyof typeof JOB_REASONS, "invalid_request">
  | Extract<CareReason, "invalid" | "failed" | "no_answer">;

export type ReadingAnswer = "earlier_today" | "log_only" | "odometer_wrong";
type Reading = { km: number; at: string };
export type ReadingQuestion = {
  /** The vehicle's odometer now, in km. */
  current: number;
  /** That reading is a voided job's. */
  fromVoid: boolean;
  earlier: Reading | null;
  later: Reading | null;
  /** The answers that are open: any reading can be saved with one of them (Mark, 23 Dec 2026). */
  answers: ReadingAnswer[];
};
export type HoldConflict = {
  kind: "booking" | "hold" | "job" | "downtime" | "transfer";
  /** Null for a mechanic, who can't open an order. */
  orderId: string | null;
  orderNumber: number | null;
  from: string;
  until: string | null;
  out: boolean;
};
export type JobRefusal = {
  ok: false;
  reason: JobReason;
  question?: ReadingQuestion;
  conflict?: HoldConflict;
  /** With unit_taken: until when the vehicle is free; null if it is not. */
  freeUntil?: string | null;
  /** With hold_until_past: the end has to be after this. */
  earliest?: string;
  /** With task_archived: which. */
  taskIds?: string[];
};
export type JobAnswer = { ok: true } | JobRefusal;

export type JobFunction = "log_job" | "open_job" | "save_job" | "close_job";
/** A signed-in member's client on the platform schema. */
export type JobDb = {
  rpc(
    fn: JobFunction | "void_job",
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: DbError }>;
};

function raised(error: NonNullable<DbError>): JobReason {
  if (isOrderTryAgain(error)) return "try_again";
  const reason = raisedReason(error, JOB_REASONS);
  if (reason) return reason === "invalid_request" ? "invalid" : reason;
  if (error.code === "42501") return "not_allowed";
  // Only the code: an error's text can hold what a person typed.
  console.error("job save failed", error.code ?? "");
  return "failed";
}

type Raw = {
  ok?: unknown;
  reason?: unknown;
  current: number;
  current_from_void: boolean;
  earlier: Reading | null;
  later: Reading | null;
  answers: ReadingAnswer[];
  conflict: {
    kind: HoldConflict["kind"];
    order_id: string | null;
    order_number: number | null;
    from: string;
    until: string | null;
    out: boolean;
  };
  free_until: string | null;
  earliest: string;
};

function read({ data, error }: { data: unknown; error: DbError }): JobAnswer {
  if (error) return { ok: false, reason: raised(error) };
  const answer = (data ?? {}) as Raw;
  if (answer.ok === true) return { ok: true };
  const reason = ANSWERED.find((known) => known === answer.reason);
  switch (reason) {
    case undefined:
      console.error("job save refused for an unknown reason");
      return { ok: false, reason: "failed" };
    case "lower_reading":
    case "above_later_reading":
    case "above_odometer":
      return {
        ok: false,
        reason,
        question: {
          current: answer.current,
          fromVoid: answer.current_from_void,
          earlier: answer.earlier,
          later: answer.later,
          answers: answer.answers,
        },
      };
    case "unit_taken": {
      const { order_id, order_number, kind, from, until, out } =
        answer.conflict;
      return {
        ok: false,
        reason,
        conflict: {
          kind,
          orderId: order_id,
          orderNumber: order_number,
          from,
          until,
          out,
        },
        freeUntil: answer.free_until,
      };
    }
    case "hold_until_past":
      return { ok: false, reason, earliest: answer.earliest };
    default:
      return { ok: false, reason };
  }
}

export async function sendJob(
  db: JobDb,
  fn: JobFunction,
  tenantId: string,
  job: Record<string, unknown>,
  unit: DistanceUnit,
  /** With "odometer_wrong": the vehicle's reading, in km, that was called wrong. */
  about?: number,
): Promise<JobAnswer> {
  const call = async (what: Record<string, unknown>) =>
    read(await db.rpc(fn, { p_tenant_id: tenantId, p_job: what }));
  // "The odometer was wrong" is about the reading its question named. It is
  // passed on only when the database asks about that very one; at another
  // one it asks again. A job saved under this key already (its answer was
  // lost) is found only by all that was sent then.
  const send = async (what: Record<string, unknown>) => {
    if (what.lower_answer !== "odometer_wrong" || about === undefined)
      return call(what);
    const asks = { ...what };
    delete asks.lower_answer;
    const answer = await call(asks);
    return !answer.ok &&
      (answer.question?.current === about || answer.reason === "key_reused")
      ? call(what)
      : answer;
  };
  const answer = await send(job);
  // In miles, the very reading on show can convert to a tenth of a km beside
  // it: that reading is meant, and there is nothing to ask.
  const km = job.odometer_km;
  if (!answer.ok && answer.question && typeof km === "number") {
    const { current, earlier, later } = answer.question;
    const meant = [current, earlier?.km, later?.km].find(
      (other) =>
        other !== undefined && other !== km && showsSame(other, km, unit),
    );
    if (meant !== undefined) return send({ ...job, odometer_km: meant });
  }
  // Sent again after that answer was lost: the job under this key has the
  // reading beside it. Nothing new is written under a key that is taken.
  if (!answer.ok && answer.reason === "key_reused" && typeof km === "number")
    for (const step of [-1, 1]) {
      const beside = Math.round(km * 10 + step) / 10;
      if (!showsSame(beside, km, unit)) continue;
      const again = await send({ ...job, odometer_km: beside });
      if (again.ok) return again;
    }
  return answer;
}

export async function voidJob(
  db: JobDb,
  tenantId: string,
  jobId: string,
  reason: string,
): Promise<JobAnswer> {
  return read(
    await db.rpc("void_job", {
      p_tenant_id: tenantId,
      p_job_id: jobId,
      p_reason: reason,
    }),
  );
}
