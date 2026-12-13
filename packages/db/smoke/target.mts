// The smoke runner's target check (neon-move-plan.md, stage 5 build
// outline, row 5.6; K11): the runner runs against a Neon branch with that
// environment's own key, never live's. It refuses before anything is sent
// unless every one of these holds:
//
// 1. The env file says MW_SMOKE_TARGET=neon-branch and MW_SMOKE_THROWAWAY=yes.
// 2. The sign-in switch is better-auth (the checks are of the Neon path).
// 3. The Data API's address is https on a *.neon.tech host naming an
//    endpoint (ep-…), and the direct address is on the same endpoint
//    (its -pooler host or the direct one) and the same database, so one
//    branch's API can't be paired with another database.
// 4. Neither address names a live marker (LIVE_MARKERS).
// 5. The kid the signer signs with (signingKid()) names a throwaway
//    environment: smoke… or staging… (§8b.7: a kid names its environment).
//
// The Neon-branch checks ask more (checkBranchTarget()): a smoke… kid, no
// staging marker, and every live-safe check passed in the same run.
//
// Its refusals and readiness lines carry fixed words only, never a value.
import {
  LIVE_CHECK_IDS,
  type BranchGate,
  type CheckResult,
} from "../src/smoke/judge.ts";

export type { BranchGate };

/**
 * The same run's live-safe answer (runLiveChecks()), or undefined when that
 * test did not get an answer (it threw, or was not run).
 */
export type LiveRun =
  | { ran: false }
  | { ran: true; results: readonly CheckResult[] }
  | undefined;

/**
 * Text that marks live, refused anywhere in either address: live's
 * Supabase project today. **Live's Neon endpoint id (ep-…) and its
 * database's name are added here once they exist** (they don't yet, at
 * step 5.7; the runbook, docs/platform/neon-runbook.md, says so). Until
 * then the markers can't see live's Neon endpoint, which is why the
 * Neon-branch checks also wait for the same run's live-safe checks
 * (checkBranchTarget()).
 */
export const LIVE_MARKERS: readonly string[] = Object.freeze([
  "mfaqydyoweerlqsgwnay",
]);

/**
 * Text that marks staging, refused anywhere in either address for the
 * Neon-branch checks: staging's Supabase project today. **Staging's Neon
 * endpoint id (ep-…) is added here once staging's Neon project exists**
 * (it doesn't yet, at step 5.7).
 */
export const STAGING_MARKERS: readonly string[] = Object.freeze([
  "qafhmdxsodeqkeznafaq",
]);

export type SmokeTargetInput = {
  /** MW_SMOKE_TARGET from the env file. */
  target?: string;
  /** MW_SMOKE_THROWAWAY from the env file. */
  throwaway?: string;
  switchOn: boolean;
  /** dataApiUrl()'s answer, or null if it refused. */
  apiUrl: string | null;
  /** directAddress()'s host and database, or null if it refused. */
  direct: { host: string; database: string } | null;
  /** signingKid()'s answer, or null if the signer refused. */
  kid: string | null;
};

export type SmokeTarget = { ok: true } | { ok: false; reason: string };

const NEON_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.neon\.tech$/;
const ENDPOINT = /^(ep-[a-z0-9-]+?)(-pooler)?$/;
const THROWAWAY_KID = /^(smoke|staging)[a-z0-9._-]*$/;

/** The endpoint id a Neon host names in its first label, or null. */
function endpointOf(host: string): string | null {
  const h = host.toLowerCase();
  if (!NEON_HOST.test(h)) return null;
  return ENDPOINT.exec(h.split(".")[0])?.[1] ?? null;
}

const refuse = (reason: string): SmokeTarget => ({ ok: false, reason });

export function checkSmokeTarget(i: SmokeTargetInput): SmokeTarget {
  if (i.target !== "neon-branch")
    return refuse("the env file does not say MW_SMOKE_TARGET=neon-branch");
  if (i.throwaway !== "yes")
    return refuse("the env file does not say MW_SMOKE_THROWAWAY=yes");
  if (!i.switchOn)
    return refuse("the sign-in switch is not better-auth: nothing to check");
  if (!i.apiUrl) return refuse("the Data API's address can't be read");
  if (!i.direct) return refuse("the direct address can't be read");

  const text =
    `${i.apiUrl} ${i.direct.host} ${i.direct.database}`.toLowerCase();
  if (LIVE_MARKERS.some((m) => text.includes(m.toLowerCase())))
    return refuse("an address names live");

  let api: URL;
  try {
    api = new URL(i.apiUrl);
  } catch {
    return refuse("the Data API's address can't be read");
  }
  if (api.protocol !== "https:") return refuse("the Data API is not https");
  const apiEndpoint = endpointOf(api.hostname);
  if (!apiEndpoint)
    return refuse("the Data API is not on a Neon endpoint's host");
  const directEndpoint = endpointOf(i.direct.host);
  if (!directEndpoint)
    return refuse("the direct address is not on a Neon endpoint's host");
  if (apiEndpoint !== directEndpoint)
    return refuse(
      "the Data API and the direct address name different endpoints",
    );
  const apiDatabase = decodeURIComponent(api.pathname.split("/")[1] ?? "");
  if (apiDatabase !== i.direct.database)
    return refuse(
      "the Data API and the direct address name different databases",
    );

  if (!i.kid || /^live/.test(i.kid) || !THROWAWAY_KID.test(i.kid))
    return refuse("the signing key's kid names no throwaway environment");
  return { ok: true };
}

const SMOKE_KID = /^smoke[a-z0-9._-]*$/;

/**
 * The Neon-branch checks leave a lasting shop (the held lock's: its audit
 * rows are kept by design, so its tenant can't be deleted), so they run
 * only on a throwaway branch (Mark, 12 Dec 2026): everything
 * checkSmokeTarget() asks, and a smoke… kid (never staging's), and no
 * staging marker in either address, whatever the live-safe checks may do.
 *
 * **And every live-safe check passed in the same run** (5.6 review point
 * 1). Nothing else ties the signing key's kid to the database: a smoke key
 * pointed at an endpoint no marker names yet (live's Neon endpoint before
 * its id is in LIVE_MARKERS) passes every test above. A passing
 * timeout_authenticated proves that this Data API trusts this key, and so
 * that the key is this branch's. Any live-safe failure, a check missing, or
 * no answer at all: the branch checks are not run, with the reason.
 */
export function checkBranchTarget(
  i: SmokeTargetInput,
  live: LiveRun,
): BranchGate {
  const base = checkSmokeTarget(i);
  if (!base.ok) return base;
  if (!i.kid || !SMOKE_KID.test(i.kid))
    return {
      ok: false,
      reason:
        "the held-lock check leaves a shop: only a smoke kid's throwaway branch",
    };
  const text =
    `${i.apiUrl} ${i.direct?.host} ${i.direct?.database}`.toLowerCase();
  if (STAGING_MARKERS.some((m) => text.includes(m.toLowerCase())))
    return { ok: false, reason: "an address names staging" };
  if (!live || !live.ran)
    return {
      ok: false,
      reason: "the live-safe checks did not run in this run",
    };
  const seen = new Set(live.results.map((r) => r.id));
  const missing = LIVE_CHECK_IDS.filter((id) => !seen.has(id));
  if (missing.length > 0)
    return {
      ok: false,
      reason: `the live-safe checks did not all run in this run (missing: ${missing.join(", ")})`,
    };
  // Any result that did not pass, whatever its id (an id is a fixed word).
  const failed = [
    ...new Set(live.results.filter((r) => r.pass !== true).map((r) => r.id)),
  ];
  if (failed.length > 0)
    return {
      ok: false,
      reason: `the live-safe checks did not all pass in this run (failed: ${failed.join(", ")})`,
    };
  return { ok: true, scope: "branch" };
}

const yn = (b: boolean) => (b ? "yes" : "no");

/** What the runner prints before it checks: yes or no, never a value. */
export function readinessLines(i: SmokeTargetInput): string[] {
  return [
    `target is neon-branch: ${yn(i.target === "neon-branch")}`,
    `marked throwaway: ${yn(i.throwaway === "yes")}`,
    `sign-in switch on: ${yn(i.switchOn)}`,
    `Data API address readable: ${yn(!!i.apiUrl)}`,
    `direct address readable: ${yn(!!i.direct)}`,
    `signing key readable: ${yn(!!i.kid)}`,
  ];
}
