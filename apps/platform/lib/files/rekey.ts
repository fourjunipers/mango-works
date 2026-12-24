import type { FilesDb } from "./connect";
import type { FilesKey } from "./crypto";
import { lockPassportNumberAgain } from "./passport-number";

/**
 * Changing the key (the building plan, revision 2, section 5): every stored
 * passport number that an older key locked is locked again with the newest.
 * The database's rekey_passport_numbers() (20270101003620) "gives the next
 * numbers that are locked with an old key; our server locks them with the
 * new one and hands them back, with new fingerprints." It writes a number
 * only if it is still the one that was read, writes no history and leaves
 * updated_at as it is.
 *
 * Nothing here logs, prints or returns a number, locked or not: the answer
 * is three counts. A number that can't be read with any key we have is left
 * as it is ("never cleared by itself") and counted: while one is left, the
 * old key must stay.
 */
export type Rekeyed =
  | { ok: true; rewritten: number; unreadable: number; left: number }
  | { ok: false; reason: "not_allowed" | "bad_input" | "no_answer" };

type Next = { id: string; tenant_id: string; number: string };
type Written = { id: string; was: string; now: string };
type Told = { ok: true; written: number; not_written: number; left: number; numbers: Next[] } | { ok: false; reason: string };

/** How often the whole list is gone through again for rows that were busy or changed meanwhile. */
const PASSES = 5;

export async function rekeyPassportNumbers(
  config: { keys: readonly FilesKey[]; dbSecret: string },
  db: FilesDb,
  options: { pageSize?: number } = {},
): Promise<Rekeyed> {
  const pageSize = Math.min(Math.max(options.pageSize ?? 100, 1), 200);
  const keyId = config.keys[0].id;

  const ask = async (written: Written[], after: string | null): Promise<Told | Extract<Rekeyed, { ok: false }>> => {
    const called = await db.rpc("rekey_passport_numbers", {
      p_secret: config.dbSecret,
      p_key_id: keyId,
      p_written: written,
      p_after: after,
      p_limit: pageSize,
    });
    if (called.error) return { ok: false, reason: called.error.code === "42501" ? "not_allowed" : "no_answer" };
    const told = called.data as Told | null;
    if (!told || typeof told !== "object") return { ok: false, reason: "no_answer" };
    if (!told.ok) return { ok: false, reason: told.reason === "bad_input" ? "bad_input" : "no_answer" };
    return told;
  };

  let rewritten = 0;
  let unreadable = 0;
  let left = 0;
  for (let pass = 0; pass < PASSES; pass += 1) {
    let pending: Written[] = [];
    let after: string | null = null;
    let passWrote = 0;
    let passMissed = 0;
    unreadable = 0;
    for (;;) {
      // One call writes what the last page gave and reads the next page.
      const told = await ask(pending, after);
      if (!told.ok) return told as Extract<Rekeyed, { ok: false }>;
      passWrote += told.written;
      passMissed += told.not_written;
      left = told.left;
      if (pending.length === 0 && told.numbers.length === 0) break;
      pending = [];
      for (const next of told.numbers) {
        const again = lockPassportNumberAgain(config.keys, next.tenant_id, next.number);
        if (!again.ok) unreadable += 1;
        else if (again.changed) pending.push({ id: next.id, was: next.number, now: again.stored });
      }
      if (told.numbers.length > 0) after = told.numbers[told.numbers.length - 1].id;
    }
    rewritten += passWrote;
    // A row that was busy, or whose number changed meanwhile, comes again.
    if (passMissed === 0 || left <= unreadable) break;
  }
  return { ok: true, rewritten, unreadable, left };
}

/** The command's one line: counts and our own words, nothing else. */
export function rekeyReport(done: Rekeyed): string {
  if (!done.ok) return `Stopped: ${done.reason}. Nothing more was written.`;
  return [
    `Passport numbers locked again with the newest key: ${done.rewritten}.`,
    `Can't be read (left as they are): ${done.unreadable}.`,
    `Still locked with an older key: ${done.left}.`,
    done.left === 0 ? "No passport number needs the old key any more." : "The old key must stay.",
  ].join(" ");
}
