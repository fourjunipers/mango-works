import type {
  Abilities,
  LetGoHold,
  OpenPage,
  Payment,
  Payments,
  Refusal,
  RefundPayment,
  Standing,
  TakeFromHold,
} from "./types";

/**
 * What a provider's own code hands over: a `Standing` without what is worked
 * out from it in one place (standing.ts).
 */
type Bare<T> = T extends Standing
  ? Omit<T, "open" | "payments"> & {
      payments: Omit<Payment, "leftToRefund">[];
    }
  : never;
export type Facts = Bare<Standing>;

export type FactsAnswer = { ok: true; facts: Facts } | Refusal;

/**
 * A provider's own code, for one account. Only client.ts calls it, with
 * input it has checked. It may throw anything: the client answers
 * `no_answer`, and what was thrown goes no further.
 */
export type Provider = {
  abilities: Abilities;
  openPage(page: OpenPage): Promise<FactsAnswer>;
  closePage(ref: string): Promise<FactsAnswer>;
  standing(ref: string): Promise<FactsAnswer>;
  takeFromHold(take: TakeFromHold): Promise<FactsAnswer>;
  letGoHold(letGo: LetGoHold): Promise<FactsAnswer>;
  refund(refund: RefundPayment): Promise<FactsAnswer>;
  readMessage: Payments["readMessage"];
  changedSince: Payments["changedSince"];
};
