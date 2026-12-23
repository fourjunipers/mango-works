import { fromKm, parseDistance, toKm, type DistanceUnit } from "./distance";
import { isIsoDate } from "./fleet";
import { moneyInputValue, parseMoney } from "./money";
import { fromLocalInput, toLocalInput } from "./shop-time";

/**
 * A maintenance job's form (fleet care 6, issue 337): what is typed, and
 * what a job function takes of it. One reader for the form's four uses:
 * a job done already ("log"), one started ("start"), changed ("edit") and
 * closed ("close"). An error is a key of the messages "FleetJobs.problem".
 */
export type JobUse = "log" | "start" | "edit" | "close";

export type JobHold = {
  blockId: string;
  /** Texts as the database wrote them: a Date drops the microseconds. */
  from: string;
  /** Null: until the job is closed. */
  until: string | null;
  /** False: its end has passed, so it blocks nothing any more. */
  running: boolean;
};

export type SavedJob = {
  id: string;
  status: "open" | "done" | "void";
  /** As the database wrote it; it goes back unchanged. */
  updatedAt: string;
  tasks: { id: string; note: string | null }[];
  notes: string | null;
  doneByKind: "in_house" | "garage" | null;
  doneByUser: string | null;
  garage: string | null;
  /** Minor units; null for none, and for those who may not see them. */
  parts: number | null;
  labour: number | null;
  hold: JobHold | null;
};

export type TypedJob = {
  tasks: string[];
  date: string;
  reading: string;
  notes: string;
  /** "" not said, "team" ours, "garage", or a team member's id. */
  who: string;
  garage: string;
  parts: string;
  labour: string;
  block: boolean;
  untilClosed: boolean;
  /** A `datetime-local` value at the vehicle's place. */
  until: string;
};

export type JobField =
  | "tasks"
  | "date"
  | "reading"
  | "notes"
  | "garage"
  | "parts"
  | "labour"
  | "until";
export type JobProblem =
  | "nothing"
  | "date"
  | "distance"
  | "noteTooLong"
  | "garageTooLong"
  | "money"
  | "until";
export type JobProblems = Partial<Record<JobField, JobProblem>>;

/** What a job function takes, less the ids and the key. */
export type JobSent = {
  tasks?: { task_id: string; note: string | null }[];
  notes?: string | null;
  done_by_kind?: "in_house" | "garage" | null;
  done_by_user?: string | null;
  garage_name?: string | null;
  parts_cost?: number | null;
  labour_cost?: number | null;
  done_on?: string;
  odometer_km?: number;
  /** The answer to the question about the reading. */
  lower_answer?: "earlier_today" | "log_only" | "odometer_wrong";
  hold?: boolean;
  hold_until?: string | null;
  hold_seen?: { block_id: string; until: string | null } | null;
};

/**
 * What goes of the costs: what was "changed"; "both" once this form has sent
 * any, as a job that may be saved already is compared with what is sent, and
 * a cost taken out has to say so; "none" once they were refused.
 */
export type JobCosts = "changed" | "both" | "none";

export type JobPlace = {
  unit: DistanceUnit;
  currency: string;
  /** The vehicle's place: its days and times are read there. */
  zone: string;
};

/** The boxes as a job fills them; blank for a new one. `today` is the day proposed. */
export function typedJob(
  job: SavedJob | null,
  { currency, zone }: JobPlace,
  today: string,
): TypedJob {
  const money = (minor: number | null | undefined) =>
    minor == null ? "" : moneyInputValue(minor, currency);
  // One that has ended blocks nothing: the box shows what is, not what was.
  const hold = job?.hold?.running ? job.hold : null;
  return {
    tasks: job?.tasks.map((task) => task.id) ?? [],
    date: today,
    reading: "",
    notes: job?.notes ?? "",
    who:
      job?.doneByKind === "garage"
        ? "garage"
        : job?.doneByKind === "in_house"
          ? (job.doneByUser ?? "team")
          : "",
    garage: job?.garage ?? "",
    parts: money(job?.parts),
    labour: money(job?.labour),
    block: hold !== null,
    untilClosed: hold === null || hold.until === null,
    until: hold?.until ? toLocalInput(new Date(hold.until), zone) : "",
  };
}

const sameTasks = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * The boxes as the function takes them, or what is wrong with each. A job
 * that is there gets only what changed since `shown`: a key left out means
 * no change. The hold's keys go only when the person changed the hold, with
 * the hold as the page was given it, so an old form never puts one back.
 */
export function readJob(
  use: JobUse,
  typed: TypedJob,
  shown: TypedJob,
  job: SavedJob | null,
  { unit, currency, zone }: JobPlace,
  sendCosts: JobCosts = "changed",
): { job: JobSent } | { errors: JobProblems } {
  const errors: JobProblems = {};
  const sent: JobSent = {};
  const isNew = use === "log" || use === "start";

  const notes = typed.notes.trim();
  if (typed.tasks.length === 0 && notes === "") errors.tasks = "nothing";
  if (isNew || !sameTasks(typed.tasks, shown.tasks))
    sent.tasks = typed.tasks.map((id) => ({
      task_id: id,
      note: job?.tasks.find((task) => task.id === id)?.note ?? null,
    }));
  if ([...notes].length > 2000) errors.notes = "noteTooLong";
  if (notes !== shown.notes.trim()) sent.notes = notes || null;

  const garage = typed.who === "garage" ? typed.garage.trim() : "";
  const shownGarage = shown.who === "garage" ? shown.garage.trim() : "";
  if ([...garage].length > 200) errors.garage = "garageTooLong";
  if (typed.who !== shown.who || garage !== shownGarage) {
    sent.done_by_kind =
      typed.who === "" ? null : typed.who === "garage" ? "garage" : "in_house";
    sent.done_by_user = ["", "team", "garage"].includes(typed.who)
      ? null
      : typed.who;
    sent.garage_name = garage || null;
  }

  const costs = (["parts", "labour"] as const).map((field) => {
    const text = typed[field].trim();
    const amount = text === "" ? null : parseMoney(text, currency);
    if (text !== "" && amount === null && sendCosts !== "none")
      errors[field] = "money";
    return { field, amount, changed: text !== shown[field].trim() };
  });
  const anyCost = costs.some(({ changed }) => changed);
  for (const { field, amount, changed } of costs)
    if (
      sendCosts === "both" ||
      (sendCosts === "changed" && (changed || (isNew && anyCost)))
    )
      sent[`${field}_cost`] = amount;

  if (use === "log" || use === "close") {
    const date = typed.date.trim();
    if (isIsoDate(date) && date >= "2000-01-01") sent.done_on = date;
    else errors.date = "date";
    const reading = parseDistance(typed.reading);
    if (typeof reading === "number") sent.odometer_km = toKm(reading, unit);
    else errors.reading = "distance";
  }

  if (use === "start" || use === "edit") {
    const changed =
      typed.block !== shown.block ||
      (typed.block &&
        (typed.untilClosed !== shown.untilClosed ||
          (!typed.untilClosed && typed.until !== shown.until)));
    if (changed && !typed.block) sent.hold = false;
    if (changed && typed.block) {
      const until = typed.untilClosed
        ? null
        : fromLocalInput(typed.until, zone);
      if (!typed.untilClosed && !until) errors.until = "until";
      sent.hold = true;
      sent.hold_until = until?.toISOString() ?? null;
      if (use === "edit")
        sent.hold_seen = job?.hold
          ? { block_id: job.hold.blockId, until: job.hold.until }
          : null;
    }
  }
  return Object.keys(errors).length > 0 ? { errors } : { job: sent };
}

/** Whether two readings show as the same number in the shop's unit. */
export const showsSame = (a: number, b: number, unit: DistanceUnit) =>
  fromKm(a, unit) === fromKm(b, unit);
