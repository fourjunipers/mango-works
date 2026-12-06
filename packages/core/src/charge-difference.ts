/**
 * The difference between what an order was charged and what it comes to now
 * (docs/phase-3-plan.md §6.3, S5): `chargeDifference(old, next)`.
 *
 * A charge is stored once and never edited (plan §3.2). When an edit
 * re-prices an order whose charge already has money against it (a tax
 * invoice shows that money), the charge stays and a `difference` charge is
 * added for the change: above 0 when the customer owes more, below 0 (a
 * credit) when less. The credit is then used by the ledger's credit routine
 * (§6.4 "Credit"). A charge with no money on it is simply voided and
 * replaced; that is the caller's choice, not this function's.
 *
 * Pure addition and subtraction, per rate group, in whole minor units: the
 * groups (rate, gross, net, VAT) are the new quote's less the old charges',
 * and so are the lines, so a difference adds up exactly as its two quotes
 * did. Nothing is re-rounded.
 *
 * A difference charge is all one way (§14, stage 5: a credit's rate groups
 * are negative and add up to its total with what is not taxable). When one
 * rate goes up and another down (a shop with two VAT rates, an edit that
 * moves money from one to the other), two charges come back: one with the
 * groups that went up, one with those that went down. Each takes the lines
 * of its own rates; a rate whose difference is 0 has its lines (which add up
 * to 0) put on the first charge.
 */

/** A rate group of a charge. `rateBp` null is what is not taxable. */
export type DifferenceGroup = {
  rateBp: number | null;
  gross: bigint;
  net: bigint;
  vat: bigint;
};

/** The figures of a line that the difference needs. */
export type DifferenceLine = {
  amount: bigint;
  taxAmount: bigint;
  taxRateBp: number | null;
  /** True when the amount holds its VAT; false when VAT is added on top. */
  taxInclusive: boolean;
};

/** A charge as the difference reads it: its taxed groups and its lines. */
export type DifferenceCharge = {
  total: bigint;
  taxTotal: bigint;
  /** Taxed groups only: the rest of the total is not taxable. */
  groups: readonly {
    rateBp: number;
    gross: bigint;
    net: bigint;
    vat: bigint;
  }[];
  lines: readonly DifferenceLine[];
};

/** Which line a difference carries: a new one as it is, an old one taken back. */
export type LinePick =
  | { from: "next"; index: number }
  | { from: "old"; charge: number; index: number };

export type Difference = {
  total: bigint;
  taxTotal: bigint;
  /** Taxed groups, each of the total's sign (or 0 in no part). */
  groups: { rateBp: number; gross: bigint; net: bigint; vat: bigint }[];
  /** What is not taxable, of the total's sign. */
  nonTaxable: bigint;
  /** New lines as they are, old lines negated (kind `credit`). */
  lines: LinePick[];
};

const ZERO = BigInt(0);

type Key = number | "none";
const keyOf = (rateBp: number | null): Key =>
  rateBp === null ? "none" : rateBp;

const lineGross = (line: DifferenceLine) =>
  line.taxInclusive ? line.amount : line.amount + line.taxAmount;

/**
 * A charge as store_charges() would have taken it: its rate groups' VAT is
 * its VAT, its lines add up to it, and every part has the charge's sign.
 * A charge below 0 (a credit difference, a swap or an early return; §14,
 * stage 5) has groups at or below 0 and is not taxable at or below 0, so
 * every comparison is made in the charge's own sign (issue 128): a credit's
 * groups may not come to more credit than the whole credit, and a group may
 * not pull against the total. A charge of 0 counts as above.
 */
function check(charge: DifferenceCharge, what: string) {
  const sign = charge.total < ZERO ? BigInt(-1) : BigInt(1);
  const groupsGross = charge.groups.reduce((sum, g) => sum + g.gross, ZERO);
  const groupsVat = charge.groups.reduce((sum, g) => sum + g.vat, ZERO);
  for (const group of charge.groups) {
    if (group.gross !== group.net + group.vat)
      throw new RangeError(
        `${what}: a rate group's net and VAT are not its gross`,
      );
    if (sign * group.gross < ZERO || sign * group.net < ZERO || sign * group.vat < ZERO)
      throw new RangeError(`${what}: a rate group pulls against the total`);
  }
  if (groupsVat !== charge.taxTotal)
    throw new RangeError(`${what}: the rate groups' VAT is not the charge's`);
  const linesGross = charge.lines.reduce((sum, l) => sum + lineGross(l), ZERO);
  const linesVat = charge.lines.reduce((sum, l) => sum + l.taxAmount, ZERO);
  if (linesGross !== charge.total || linesVat !== charge.taxTotal)
    throw new RangeError(`${what}: the lines do not add up to the charge`);
  // What is not taxable (the total less the taxed groups) has the total's
  // sign: the groups come to no more than the total, in its own sign.
  if (sign * (charge.total - groupsGross) < ZERO)
    throw new RangeError(
      `${what}: the rate groups come to more than the total`,
    );
}

/**
 * The difference charge(s) between the charges an order keeps (`old`: the
 * ones with money on them, added together) and what the order comes to now
 * (`next`, one quote). Answers nothing when nothing changed, one charge when
 * every rate moved the same way, two (up first, then down) when not.
 */
export function chargeDifference(
  old: readonly DifferenceCharge[],
  next: DifferenceCharge,
): Difference[] {
  old.forEach((charge, i) => check(charge, `Old charge ${i}`));
  check(next, "The new charge");

  type Part = { gross: bigint; net: bigint; vat: bigint; lines: LinePick[] };
  const parts = new Map<Key, Part>();
  const part = (key: Key) => {
    let found = parts.get(key);
    if (!found) {
      found = { gross: ZERO, net: ZERO, vat: ZERO, lines: [] };
      parts.set(key, found);
    }
    return found;
  };
  const addGroups = (charge: DifferenceCharge, sign: bigint) => {
    let taxed = ZERO;
    for (const group of charge.groups) {
      const p = part(group.rateBp);
      p.gross += sign * group.gross;
      p.net += sign * group.net;
      p.vat += sign * group.vat;
      taxed += group.gross;
    }
    const none = part("none");
    none.gross += sign * (charge.total - taxed);
    none.net += sign * (charge.total - taxed);
  };
  addGroups(next, BigInt(1));
  for (const charge of old) addGroups(charge, BigInt(-1));

  next.lines.forEach((line, index) =>
    part(keyOf(line.taxRateBp)).lines.push({ from: "next", index }),
  );
  old.forEach((charge, c) =>
    charge.lines.forEach((line, index) =>
      part(keyOf(line.taxRateBp)).lines.push({ from: "old", charge: c, index }),
    ),
  );

  const build = (keys: Key[]): Difference => {
    const groups: Difference["groups"] = [];
    let nonTaxable = ZERO;
    let total = ZERO;
    let taxTotal = ZERO;
    const lines: LinePick[] = [];
    for (const key of keys) {
      const p = parts.get(key)!;
      total += p.gross;
      taxTotal += p.vat;
      lines.push(...p.lines);
      if (key === "none") nonTaxable += p.gross;
      else if (p.gross !== ZERO || p.vat !== ZERO)
        groups.push({ rateBp: key, gross: p.gross, net: p.net, vat: p.vat });
    }
    groups.sort((a, b) => a.rateBp - b.rateBp);
    return { total, taxTotal, groups, nonTaxable, lines };
  };

  const keys = [...parts.keys()];
  const sign = (key: Key) => {
    const p = parts.get(key)!;
    // A rate's VAT moves with its gross; should rounding ever leave one at
    // 0 and the other not, the non-zero one decides.
    const s = p.gross !== ZERO ? p.gross : p.vat;
    return s > ZERO ? 1 : s < ZERO ? -1 : 0;
  };
  const up = keys.filter((k) => sign(k) > 0);
  const down = keys.filter((k) => sign(k) < 0);
  const still = keys.filter((k) => sign(k) === 0);
  for (const key of [...up, ...down]) {
    const p = parts.get(key)!;
    if (p.gross * p.vat < ZERO)
      throw new RangeError("A rate group's VAT moved against its gross");
  }
  if (up.length === 0 && down.length === 0) return [];
  const answer: Difference[] = [];
  if (up.length > 0) answer.push(build([...up, ...still]));
  if (down.length > 0)
    answer.push(build(up.length > 0 ? down : [...down, ...still]));
  return answer;
}
