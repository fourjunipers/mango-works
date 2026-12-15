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

/** The units the picker may offer: not the bike out now, none busy in the window, none out overdue. */
export function freeForSwap<U extends { id: string }>(
  units: readonly U[],
  not: { out: string; busy: readonly string[]; overdue: readonly string[] },
): U[] {
  const taken = new Set([not.out, ...not.busy, ...not.overdue]);
  return units.filter((u) => !taken.has(u.id));
}
