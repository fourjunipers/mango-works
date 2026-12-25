/**
 * Money sent from the order page, from the press until a sure answer comes.
 *
 * The ledger answers the same request under a key it has seen with "ok" and
 * writes nothing; with another amount it answers key_reused and writes
 * nothing. So a press after a lost answer sends the very same request again,
 * and nothing of it can be changed: another amount under the old key would be
 * refused, and the same money under a new key would be saved twice.
 *
 * Kept by the page and not by the dialog, so that closing the dialog doesn't
 * forget it; leaving the page does.
 */
type Sent = { kind: string; money: { idempotencyKey: string } };
type OfKind = { kind: string };

export type Unanswered<S extends Sent, D extends OfKind> = {
  sent: S;
  /** The dialog it was first sent from: opened again, a dialog is another one. */
  from: D;
  /** An answer was lost. False: it is on its way. */
  lost: boolean;
  /** What the last press was answered. */
  reason?: string;
};

/** What a dialog shows of it. */
export type Shown<S extends Sent> = {
  sent: S;
  lost: boolean;
  reason?: string;
  /** Closed and opened again since it was sent. */
  reopened: boolean;
};

const has = (key: string) => (u: { sent: Sent }) => u.sent.money.idempotencyKey === key;

/** It is on its way; sent again, it stays the one it was. */
export function sending<S extends Sent, D extends OfKind>(
  all: Unanswered<S, D>[],
  sent: S,
  from: D,
): Unanswered<S, D>[] {
  return all.some(has(sent.money.idempotencyKey)) ? all : [...all, { sent, from, lost: false }];
}

/** A sure answer came, or staff start a new one: forgotten. */
export function settled<S extends Sent, D extends OfKind>(all: Unanswered<S, D>[], key: string) {
  return all.filter((u) => !has(key)(u));
}

export function isLost<S extends Sent, D extends OfKind>(all: Unanswered<S, D>[], key: string) {
  return all.some((u) => u.lost && has(key)(u));
}

/**
 * Does this refusal leave open whether the money was saved? After a lost
 * answer, one given before the ledger looked for the key says only that this
 * press saved nothing, and nothing of the press before it.
 */
export function stillInDoubt(reason: string, lostBefore: boolean): boolean {
  return (
    reason === "no_answer" ||
    (lostBefore && ["try_again", "server_error", "not_allowed"].includes(reason))
  );
}

export function refusedWith<S extends Sent, D extends OfKind>(
  all: Unanswered<S, D>[],
  key: string,
  reason: string,
): Unanswered<S, D>[] {
  if (!stillInDoubt(reason, isLost(all, key))) return settled(all, key);
  return all.map((u) => (has(key)(u) ? { ...u, lost: true, reason } : u));
}

/** The one a dialog shows: its own, else the oldest one of its kind. */
export function shownIn<S extends Sent, D extends OfKind>(
  all: Unanswered<S, D>[],
  dialog: OfKind | null,
): Shown<S> | null {
  if (!dialog) return null;
  const one =
    all.find((u) => u.from === dialog) ?? all.find((u) => u.sent.kind === dialog.kind);
  return one
    ? { sent: one.sent, lost: one.lost, reason: one.reason, reopened: one.from !== dialog }
    : null;
}
