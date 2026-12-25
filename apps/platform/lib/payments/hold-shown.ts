import type { OpenProblem } from "./open";
import type { CheckProblem } from "./order";
import type { StepProblem } from "./hold";
import type { Stands } from "./shown";

/** What the two windows of a card hold are told. Types only: a screen imports this. */

export type HoldPage = {
  id: string;
  stands: Stands;
  amount: number;
  currency: string;
  closesAt: string;
  endsAt: string | null;
  step: { what: "keep" | "let_go"; amount: number } | null;
};

/** `trouble`: the provider was asked and this came of it; the page is as the books have it. */
export type HoldRead =
  | { ok: true; page: HoldPage; trouble: CheckProblem | null }
  | { ok: false; reason: "not_allowed" | "try_again" | "no_answer" };

export type HoldAsked =
  | { ok: true; pageId: string; address: string; qr: string; closesAt: string; amount: number; currency: string }
  | { ok: false; reason: OpenProblem | "not_allowed"; pageId?: string };

export type PageClosed = { ok: true } | { ok: false; reason: OpenProblem | "not_allowed" };

export type StepWish =
  | { what: "let_go"; orderId: string; pageId: string }
  | { what: "keep"; orderId: string; pageId: string; amount: number; shown: { held: number; open: number } };

export type StepAsked =
  | { ok: true; what: "keep" | "let_go"; amount: number }
  | {
      ok: false;
      reason:
        | StepProblem
        | "not_in_books"
        /** Something else was asked for and isn't answered: `what`, `amount`. */
        | "step_open"
        /** The window's numbers are no longer true: `held`, `open`. */
        | "order_changed"
        | "deposit_exceeded"
        | "overpayment";
      what?: "keep" | "let_go";
      amount?: number;
      held?: number;
      open?: number;
      left?: number;
    };
