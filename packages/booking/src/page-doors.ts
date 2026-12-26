import "server-only";
import { createPublicClient } from "@mango/db/public";
import type { PagePay } from "./page-pay";

/**
 * The booking page's doors in the database (20270101003900 and 3970), called
 * as our server: the anon token and the page's own secret. Which doors there
 * are is said where each is called: booking-page.ts reads and books,
 * page-pay.ts asks how a payment stands and stops it.
 */
type Reply = { data: unknown; error: { code?: string; message: string } | null };
export type PageDoors = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<Reply>;
};
export type PageDeps = {
  /** What the doors check: 64 hex characters. */
  secret: string;
  doors?: PageDoors;
  now?: () => Date;
  /** Opens, looks at and closes payment pages. Null or missing: this site takes no payments. */
  pay?: PagePay | null;
};

export async function door(deps: PageDeps, fn: string, args: Record<string, unknown>): Promise<Reply> {
  const doors = deps.doors ?? (createPublicClient() as unknown as PageDoors);
  return doors.rpc(fn, { p_secret: deps.secret, ...args });
}

/** An error with its code, and nothing of what was sent. */
export const failed = (fn: string, code?: string) => Object.assign(new Error(`${fn} failed`), { code });
