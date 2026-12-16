/**
 * What "free" means to the swap picker (issue 126): what swap_rental_unit()
 * asks of the new bike (20261213000100: its block `[at, the old
 * reservation's block end)`, then unit_free_except()), so the dialog never
 * offers a vehicle the database then answers `unit_taken`.
 *
 *  - The window runs to the old reservation's block end (`block_period`):
 *    the rental's end plus its own after-buffer, which the new block keeps.
 *    The other bookings' buffers are in their own stored blocks already.
 *  - It is half-open, as the block is: a block that starts at its end is
 *    not in the way.
 *  - A unit still out on a rental that is overdue is never free (the third
 *    rule of unit_free_except()), whatever its blocks say.
 */

/**
 * A tstzrange's upper bound, as PostgREST gives the range
 * (`["2031-03-01 03:00:00+00","2031-03-20 05:00:00+00")`); null when it is
 * unbounded.
 */
export function rangeUpper(range: string): Date | null {
  const text = range.trim();
  if (!/^[[(].*,.*[)\]]$/.test(text)) throw new RangeError(`Not a range: ${range}`);
  const inner = text.slice(1, -1);
  const comma = inner.lastIndexOf(",");
  const upper = inner.slice(comma + 1).trim().replace(/^"(.*)"$/, "$1");
  if (upper === "" || upper === "infinity") return null;
  const at = Date.parse(upper.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00"));
  if (Number.isNaN(at)) throw new RangeError(`Not a range: ${range}`);
  return new Date(at);
}

/** The new bike's block for a swap at `at` (`blockPeriod`: the old reservation's). */
export function swapWindow(at: Date, blockPeriod: string): { to: Date | null; overlaps: string } {
  const to = rangeUpper(blockPeriod);
  return { to, overlaps: `[${at.toISOString()},${to ? to.toISOString() : ""})` };
}

/** A hold that has run out by `now` (`hold_expires_at <= now()`, as the database judges it). */
const runOut = (r: { state: string; hold_expires_at: string | null } | null, now: Date) =>
  r !== null && r.state === "held" && r.hold_expires_at !== null && Date.parse(r.hold_expires_at) <= now.getTime();

/**
 * The units with a block in the window that is in the way, as
 * unit_free_except() counts one: every block but a hold whose hold has run
 * out (issue 247 item 5b: such a unit is free, and the swap's own sweep
 * releases the hold).
 */
export function blocksInTheWay(
  blocks: readonly {
    unit_id: string;
    kind: string;
    reservation: { state: string; hold_expires_at: string | null } | null;
  }[],
  now: Date,
): string[] {
  return blocks.filter((b) => !(b.kind === "hold" && runOut(b.reservation, now))).map((b) => b.unit_id);
}

/**
 * The units already on this order at a time that overlaps or touches the
 * new one, `[at, endsAt]` with both ends in, on a live reservation other
 * than the one swapped (`except`), a hold that has run out aside: what
 * unit_on_order() refuses as unit_twice (issue 247 item 5a).
 */
export function onOrderTouching(
  rows: readonly {
    unit_id: string;
    reservation: { id: string; state: string; starts_at: string; ends_at: string; hold_expires_at: string | null };
  }[],
  time: { at: Date; endsAt: Date; except: string; now: Date },
): string[] {
  return rows
    .filter(
      ({ reservation: r }) =>
        r.id !== time.except &&
        ["held", "reserved", "out"].includes(r.state) &&
        !runOut(r, time.now) &&
        Date.parse(r.starts_at) <= time.endsAt.getTime() &&
        Date.parse(r.ends_at) >= time.at.getTime(),
    )
    .map((r) => r.unit_id);
}

/**
 * The units the picker may offer: not the bike out now, none busy in the
 * window, none out overdue, none on this order at a touching time.
 */
export function freeForSwap<U extends { id: string }>(
  units: readonly U[],
  not: { out: string; busy: readonly string[]; overdue: readonly string[]; twice?: readonly string[] },
): U[] {
  const taken = new Set([not.out, ...not.busy, ...not.overdue, ...(not.twice ?? [])]);
  return units.filter((u) => !taken.has(u.id));
}
