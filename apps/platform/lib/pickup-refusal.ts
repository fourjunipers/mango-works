import { staysOpen } from "./handover-checks";

/**
 * Where a pickup's refusal is shown: in its own dialog, with everything
 * typed, or, once that was closed, at the top of the page. A pickup takes no
 * money: that is the payment window's (lib/take-money.ts).
 */
export const pickupStays = (reason: string, open: boolean) => open && staysOpen(reason);
