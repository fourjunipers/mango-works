import "server-only";
import { createAdminClient } from "../admin";
import { onBetterAuth } from "../auth/switch";
import { dataApiUrl } from "../env";
import { createClient as createPlatformServerClient } from "../platform-server";
import { createPublicClient } from "../public";
import { createClient as createServerClient } from "../server";
import {
  judgeAnonRead,
  judgeNoToken,
  judgeRefused,
  judgeTimeout,
  NIL_UUID,
  type Answer,
  type CheckResult,
  type Verdict,
} from "./judge";

/**
 * `@mango/db/smoke`: the smoke checks that are safe on live
 * (neon-move-plan.md, stage 5 build outline, row 5.6; §8b.6). The
 * platform-admin page runs them when the button is pressed, inside the
 * platform app, so live's key never leaves the site. The runner
 * (smoke/runner.neon.test.mts) runs them against a Neon branch too.
 *
 * **No new signer caller.** Each check goes through one of 5.1's existing
 * factories, which sign as they always do, or through a plain fetch with
 * no token:
 *
 *   (a) no_token               fetch(), no Authorization, no apikey: 401
 *   (b) anon_read              createPublicClient(): rows of vehicle_types
 *   (c) timeout_anon           createPublicClient()           } public.request_settings():
 *       timeout_authenticated  @mango/db/server (the admin)   } that role, statement_timeout
 *       timeout_service_role   createAdminClient()            } 8s. Never platform_server (Q3)
 *   (d) price_writer_refused   @mango/db/platform-server (the admin's own
 *                              token): platform.cancel_rental with the nil
 *                              uuid for every id, refused 42501 (F3)
 *
 * (d) is deliberately not the price writer: that signs platform_server,
 * which is granted the 14 and would let the call in. cancel_rental never
 * reaches reserve_core(); never create_order, hold_order or reserve_order.
 *
 * Every check is one request and reads no session state. A check that
 * throws fails, and its detail never carries the error's message.
 */

export const LIVE_CHECK_IDS = [
  "no_token",
  "anon_read",
  "timeout_anon",
  "timeout_authenticated",
  "timeout_service_role",
  "price_writer_refused",
] as const;
export type LiveCheckId = (typeof LIVE_CHECK_IDS)[number];

type LiveCheck = { id: LiveCheckId; run: () => Promise<Verdict> };

/** A table anon may read, with rows on every database (reference rows). */
const PUBLIC_TABLE = "vehicle_types";

const answerOf = (a: { data: unknown; error: { code?: string } | null }) =>
  ({ data: a.data, error: a.error }) as Answer;

const settings = async (client: {
  schema(s: "public"): { rpc(fn: "request_settings"): PromiseLike<unknown> };
}) =>
  answerOf(
    (await client.schema("public").rpc("request_settings")) as {
      data: unknown;
      error: { code?: string } | null;
    },
  );

export const LIVE_CHECKS: readonly LiveCheck[] = Object.freeze([
  {
    id: "no_token",
    run: async () => {
      const res = await fetch(
        `${dataApiUrl()}/${PUBLIC_TABLE}?select=key&limit=1`,
        {
          method: "GET",
          headers: { accept: "application/json" },
          redirect: "manual",
          cache: "no-store",
          signal: AbortSignal.timeout(15_000),
        },
      );
      await res.body?.cancel();
      return judgeNoToken(res.status);
    },
  },
  {
    id: "anon_read",
    run: async () =>
      judgeAnonRead(
        answerOf(
          await createPublicClient().from(PUBLIC_TABLE).select("key").limit(1),
        ),
      ),
  },
  {
    id: "timeout_anon",
    run: async () => judgeTimeout("anon", await settings(createPublicClient())),
  },
  {
    id: "timeout_authenticated",
    run: async () =>
      judgeTimeout("authenticated", await settings(await createServerClient())),
  },
  {
    id: "timeout_service_role",
    run: async () =>
      judgeTimeout("service_role", await settings(createAdminClient())),
  },
  {
    id: "price_writer_refused",
    run: async () =>
      judgeRefused(
        answerOf(
          await (
            await createPlatformServerClient()
          ).rpc("cancel_rental", {
            p_tenant_id: NIL_UUID,
            p_order_id: NIL_UUID,
            p_rental_id: NIL_UUID,
          }),
        ),
      ),
  },
]);

/** Runs one check; a throw is a fail whose detail names no message. */
export async function runCheck(check: {
  id: string;
  run: () => Promise<Verdict>;
}): Promise<CheckResult> {
  try {
    return { id: check.id, ...(await check.run()) };
  } catch {
    return {
      id: check.id,
      pass: false,
      detail: "the check threw (its message is not shown)",
    };
  }
}

export type LiveChecksAnswer =
  { ran: false } | { ran: true; results: CheckResult[] };

/**
 * The live-safe checks, one after another. With the switch off (unset or
 * "supabase", or a value the switch refuses) nothing is run or sent: the
 * checks are of the Neon data path.
 */
export async function runLiveChecks(): Promise<LiveChecksAnswer> {
  let on = false;
  try {
    on = onBetterAuth();
  } catch {
    on = false;
  }
  if (!on) return { ran: false };
  const results: CheckResult[] = [];
  for (const check of LIVE_CHECKS) results.push(await runCheck(check));
  return { ran: true, results };
}

export type { CheckResult } from "./judge";
