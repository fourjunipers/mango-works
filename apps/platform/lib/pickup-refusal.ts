import { staysOpen } from "./handover-checks";
import type { DepositView } from "./order-view";

/**
 * Where a pickup's refusal is shown, and whether staff are told that the
 * deposit they ticked is not recorded (check-out PR 2, after its check).
 *
 * The deposit is sent only after the pickup's answer. When none comes, the
 * vehicle may be out and the money in the drawer with nothing recorded, and
 * so it stays when the next press is refused because the vehicle is out
 * already: said each time, and the deposit is never sent by itself.
 */
export function pickupRefused(
  reason: string,
  press: {
    /** Is the dialog that sent it still open? */
    open: boolean;
    /** Was a deposit ticked on this press? */
    depositTicked: boolean;
    /** Did an earlier press of this dialog, with a deposit, get no answer? */
    depositLost: boolean;
  },
): {
  /** The dialog shows it, with everything typed; else the top of the page. */
  stays: boolean;
  depositNotRecorded: boolean;
} {
  const depositNotRecorded =
    press.depositLost || (press.depositTicked && reason === "no_answer");
  return {
    stays: press.open && (staysOpen(reason) || depositNotRecorded),
    depositNotRecorded,
  };
}

/**
 * How many times a deposit was taken on the order, as money or a hold. More
 * than at the press that got no answer: it is recorded by now, and the
 * "NOT recorded" line goes.
 */
export function depositsTaken(deposits: Pick<DepositView, "events">[]): number {
  return deposits
    .flatMap((d) => d.events)
    .filter((e) => e.type === "charged" || e.type === "held").length;
}
