import type { Standing } from "../src/types";

/**
 * The smallest books that can be brought level with an answer: one
 * append-only list of rows, one routine. It is here to prove that the answer
 * to "how does this payment stand?" says enough, in whatever order and
 * however often it is asked. The real books are the database's.
 */
export type Row = {
  kind:
    | "payment"
    | "refund"
    | "chargeback"
    | "reversal"
    | "deposit_hold"
    | "deposit_capture"
    | "deposit_release";
  ref: string;
  amount: number;
};

export class Books {
  readonly rows: Row[] = [];

  private once(kind: Row["kind"], ref: string, amount: number) {
    if (!this.has(kind, ref)) this.rows.push({ kind, ref, amount });
  }

  private has(kind: Row["kind"], ref: string) {
    return this.rows.some((row) => row.kind === kind && row.ref === ref);
  }

  level({ hold, payments }: Standing) {
    if (hold) {
      this.once("deposit_hold", hold.ref, hold.amount);
      if (hold.taken) this.once("deposit_capture", hold.ref, hold.taken.amount);
      if (hold.letGo?.amount)
        this.once("deposit_release", hold.ref, hold.letGo.amount);
    }
    for (const payment of payments) {
      this.once("payment", payment.ref, payment.amount);
      for (const { ref, state, amount } of payment.refunds) {
        if (state === "done") this.once("refund", ref, amount);
        // Only our own books know whether it had been done.
        if (state === "failed" && this.has("refund", ref))
          this.once("reversal", ref, amount);
      }
      for (const { ref, withdrawn, returned } of payment.disputes) {
        if (withdrawn) this.once("chargeback", ref, withdrawn.amount);
        if (returned) this.once("reversal", ref, returned.amount);
      }
    }
  }

  /** The rows without their numbers, to compare with what a test expects. */
  get plain() {
    return this.rows.map(({ kind, amount }) => [kind, amount]);
  }
}
