import "server-only";
import { onBetterAuth } from "./auth/switch";
import { isPriceWriter, type PriceWriter } from "./price-writers";

/**
 * `@mango/db/price-writer`: the 14 price-writing functions, and nothing
 * else (neon-move-plan.md, stage 5 build outline, row 5.3; §8a point 7,
 * D5). A staff member's call to one of them leaves the platform's server
 * here; every other call, read or write, stays on the user's own client
 * (@mango/db/platform-server).
 *
 * The switch (NEXT_PUBLIC_MW_SIGN_IN, ./auth/switch.ts) chooses the side:
 *
 * - **Off** (unset or "supabase"): the user's own Supabase client, as
 *   today (./platform-server.ts's). Nothing of the Neon side is loaded.
 * - **On** ("better-auth"): the Neon Data API, every call signed
 *   `platform_server` with `sub` = the checked session's user
 *   (./data-api/price-writer.ts). With no session it throws: no token is
 *   signed and nothing is sent (never the anon token). Its fetch refuses
 *   anything but `POST /rpc/<one of the 14>` on the platform schema.
 *
 * Either way the client is `.rpc()` of the 14 alone: no `.from()`, no
 * `.schema()`, and a name outside the list is refused before anything is
 * sent. Ask for it only when the call is about to be made: after
 * getSessionUser() and after the call has been priced.
 *
 * Imported by two files only, the platform's lib/staff-booking.ts and
 * lib/order-calls.ts (ESLint's `mango-entries/price-writer-only`).
 */

export type PriceWriterError = {
  code?: string;
  message: string;
  details?: string | null;
  hint?: string | null;
};

export type PriceWriterDb = {
  readonly rpc: (
    fn: PriceWriter,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: PriceWriterError | null }>;
};

type AnyRpc = {
  rpc(
    fn: never,
    args: never,
  ): PromiseLike<{ data: unknown; error: PriceWriterError | null }>;
};

/** `.rpc()` of the 14 on `client`, and nothing else reachable. */
function onlyTheFourteen(client: AnyRpc): PriceWriterDb {
  return Object.freeze({
    rpc: async (fn: PriceWriter, args: Record<string, unknown>) => {
      if (typeof fn !== "string" || !isPriceWriter(fn))
        throw new Error(
          "price writer: not one of the 14 price-writing functions; nothing is sent",
        );
      const { data, error } = await client.rpc(fn as never, args as never);
      return { data, error };
    },
  });
}

export async function createPriceWriter(): Promise<PriceWriterDb> {
  if (onBetterAuth())
    return onlyTheFourteen(
      await (await import("./data-api/price-writer")).sessionPriceWriter(),
    );
  const { createClient } = await import("./platform-server");
  return onlyTheFourteen(await createClient());
}
