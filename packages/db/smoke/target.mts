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
// Its refusals and readiness lines carry fixed words only, never a value.

/**
 * Text that marks live, refused anywhere in either address: live's
 * Supabase project today. **At the cutover live's Neon endpoint id (ep-…)
 * and its database's name are added here** (step 5.7's runbook line).
 */
export const LIVE_MARKERS: readonly string[] = Object.freeze([
  "mfaqydyoweerlqsgwnay",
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
