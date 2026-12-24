import "server-only";
import type { createAdminClient } from "@mango/db/admin";
import { exactlyOne } from "@mango/db/rows";

/**
 * The record of every admin action (public.admin_actions, 20270101003330):
 * a "started" row before the change, a "done" or "failed" one after it. The
 * service role adds and reads; nobody changes or deletes.
 */
type Db = ReturnType<typeof createAdminClient>;

type Entry = {
  /** The action's own name, as exported from app/admin/actions.ts. */
  action: string;
  subject: "shop" | "catalog entry" | "station" | "ranking" | (string & {});
  subjectId?: string | null;
  /** The new values, never a customer's data. */
  detail?: unknown;
};

const DETAIL_MAX = 4000;
const cut = (text: string | null | undefined, max: number) =>
  text ? text.slice(0, max) : null;

/** What a change did. `ok` only when the database says a row changed. */
export type Change = { ok: boolean; subjectId?: string };

/** An answer to a write that asked for the changed rows back. */
export function changed(answer: {
  data: { id?: unknown }[] | null;
  error: unknown;
}): boolean {
  return !answer.error && !!answer.data && answer.data.length > 0;
}

/**
 * Makes one admin change between its two rows. If the first can't be
 * written, the change isn't made ("unrecorded"), so nothing happens without
 * a record. A change that throws has failed, and is thrown on. If only the
 * second can't be written, the change stands and its record shows no end.
 * A redirect comes after this, never inside `change`.
 */
export async function recorded(
  db: Db,
  admin: { id: string },
  entry: Entry,
  change: () => Promise<Change>,
): Promise<"done" | "failed" | "unrecorded"> {
  const row = {
    actor_id: admin.id,
    action: entry.action,
    subject: entry.subject,
    subject_id: cut(entry.subjectId, 100),
  };
  const detail =
    typeof entry.detail === "string" || entry.detail === undefined
      ? entry.detail
      : JSON.stringify(entry.detail);
  const { data: started, error } = await exactlyOne(
    db
      .from("admin_actions")
      .insert({ ...row, state: "started", detail: cut(detail, DETAIL_MAX) })
      .select("id"),
  );
  if (error || !started) return "unrecorded";

  const end = async ({ ok, subjectId }: Change) => {
    const state = ok ? "done" : "failed";
    const { error: unended } = await db.from("admin_actions").insert({
      ...row,
      subject_id: cut(subjectId, 100) ?? row.subject_id,
      state,
      of_id: started.id,
    });
    if (unended)
      console.error(`admin record: ${entry.action} ${state}, its end not written`);
    return state;
  };
  try {
    return await end(await change());
  } catch (error) {
    await end({ ok: false });
    throw error;
  }
}

export type AdminRecord = {
  id: number;
  at: string;
  who: string;
  action: string;
  subject: string;
  subjectId: string | null;
  detail: string | null;
  /** Null: no end was written, so how it ended isn't known. */
  outcome: "done" | "failed" | null;
};

/** The newest 100 actions, newest first. */
export async function newestRecords(db: Db): Promise<AdminRecord[]> {
  const { data: started, error } = await db
    .from("admin_actions")
    .select("id, at, actor_id, action, subject, subject_id, detail")
    .eq("state", "started")
    .order("id", { ascending: false })
    .limit(100);
  if (error) throw new Error("The admin record can't be read");
  if (started.length === 0) return [];
  const [ends, people] = await Promise.all([
    db
      .from("admin_actions")
      .select("of_id, state, subject_id")
      .in("of_id", started.map((r) => r.id)),
    db
      .from("profiles")
      .select("id, name, email")
      .in("id", [...new Set(started.map((r) => r.actor_id))]),
  ]);
  if (ends.error || people.error)
    throw new Error("The admin record can't be read");
  return started.map((r) => {
    const end = ends.data.find((e) => e.of_id === r.id);
    const person = people.data.find((p) => p.id === r.actor_id);
    return {
      id: r.id,
      at: r.at,
      who: person?.name || person?.email || r.actor_id,
      action: r.action,
      subject: r.subject,
      subjectId: end?.subject_id ?? r.subject_id,
      detail: r.detail,
      outcome:
        end?.state === "done" || end?.state === "failed" ? end.state : null,
    };
  });
}
