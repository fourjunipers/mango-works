/**
 * The LINE provider script's logic (neon-move-plan.md row 5.5): one script
 * for both brands' Supabase projects, in place of the two apps' copies
 * (apps/platform/scripts/create-line-provider.mjs, which targeted staging,
 * and apps/marketplace/scripts/create-line-provider.mjs, which targeted the
 * linked project: live). Supabase-only; it goes in stage 10.
 *
 * Why a script (docs/marketplace/decisions.md, LINE Login): LINE signs
 * web-login ID tokens with HS256 although its discovery document
 * advertises ES256, so an OIDC-type provider rejects every LINE login. The
 * dashboard only creates OIDC-type providers, and a provider's type can't be
 * changed later. An OAuth2-type provider skips the ID token and reads the
 * profile from LINE's userinfo endpoint.
 *
 * The target is always named, and live is never a default:
 *   --target local                         the local Supabase stack
 *   --target platform-staging              mango-works-staging
 *   --target marketplace-live --yes-live   the linked project (LIVE), and
 *                                          its ref typed back at a prompt
 * The Channel secret is typed at a hidden prompt and never printed, not even
 * inside a provider's or a parser's error.
 *
 * Pure: the prompts, the environment, the linked ref, the live key and the
 * Auth admin client are passed in (./run.mts wires the real ones), so the
 * tests prove every choice without a project.
 */

export const TARGETS = ["local", "platform-staging", "marketplace-live"] as const;
export type Target = (typeof TARGETS)[number];

const IDENTIFIER = "custom:line";
/**
 * The two hosted projects, each the only one its target accepts, whatever
 * is linked on this machine (coordinator's read of PR 190): staging is
 * mango-works-staging, live is today's Bike-Booking project.
 */
export const STAGING_REF = "qafhmdxsodeqkeznafaq";
export const LIVE_REF = "mfaqydyoweerlqsgwnay";
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/;
const CONFIRM_LIVE = "Type the live project's ref to go on: ";

const USAGE =
  "Name the target: --target local, --target platform-staging, or --target marketplace-live --yes-live.";

type Parsed = { ok: true; target: Target } | { ok: false; error: string };

/** The arguments: exactly one target, named; --yes-live with live only. */
export function parseArgs(argv: readonly string[]): Parsed {
  let target: string | undefined;
  let yesLive = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let value: string | undefined;
    if (arg === "--target") value = argv[++i] ?? "";
    else if (arg.startsWith("--target=")) value = arg.slice("--target=".length);
    else if (arg === "--yes-live") {
      yesLive = true;
      continue;
    } else if (arg === "--local")
      return { ok: false, error: `--local is now --target local. ${USAGE}` };
    else return { ok: false, error: `Unknown argument ${arg}. ${USAGE}` };
    if (target !== undefined)
      return { ok: false, error: `Give --target once. ${USAGE}` };
    target = value;
  }
  if (!target) return { ok: false, error: USAGE };
  if (!(TARGETS as readonly string[]).includes(target))
    return {
      ok: false,
      error: `The target is local, platform-staging or marketplace-live, not "${target}".`,
    };
  if (target === "marketplace-live" && !yesLive)
    return {
      ok: false,
      error: "marketplace-live is the LIVE project: add --yes-live to go on.",
    };
  if (target !== "marketplace-live" && yesLive)
    return { ok: false, error: "--yes-live goes with --target marketplace-live only." };
  return { ok: true, target: target as Target };
}

export type Env = Record<string, string | undefined>;

type Resolved =
  | { ok: true; label: "local" | "staging"; url: string; key: string }
  | { ok: true; label: "live"; url: string; key: null; ref: string }
  | { ok: false; error: string };

/** `url` is exactly https://<ref>.supabase.co (a trailing "/" allowed). */
function isProjectAddress(url: string, ref: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    u.host === `${ref}.supabase.co` &&
    !u.username &&
    !u.password &&
    u.pathname === "/" &&
    !u.search &&
    !u.hash
  );
}

/**
 * Where the target is, and its key where it comes from the environment.
 * Each target reads its own variables only, and each is checked against the
 * others: local must be a loopback address; staging must be exactly
 * staging's own address (STAGING_REF), so live's is refused whether or not
 * anything is linked; live is the linked project, and only if that is live's
 * own (LIVE_REF), whose key the CLI gives once its ref has been typed back.
 */
export function resolveTarget(
  target: Target,
  env: Env,
  linkedRef: string | null,
): Resolved {
  if (target === "local") {
    const url = env.NEXT_PUBLIC_SUPABASE_URL;
    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key)
      return {
        ok: false,
        error: "Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (a local app's .env.local).",
      };
    if (!LOCAL.test(url))
      return { ok: false, error: `Refusing: ${url} isn't a local address.` };
    return { ok: true, label: "local", url, key };
  }
  if (target === "platform-staging") {
    const url = env.STAGING_SUPABASE_URL;
    const key = env.STAGING_SUPABASE_SECRET_KEY;
    if (!url || !key)
      return {
        ok: false,
        error: "Set STAGING_SUPABASE_URL and STAGING_SUPABASE_SECRET_KEY (the platform's .env.local).",
      };
    if (!isProjectAddress(url, STAGING_REF))
      return {
        ok: false,
        error: `Refusing: ${url} isn't staging's address (https://${STAGING_REF}.supabase.co).`,
      };
    return { ok: true, label: "staging", url, key };
  }
  if (!linkedRef)
    return {
      ok: false,
      error: "No linked project (supabase/.temp/project-ref): run `npx supabase link` first.",
    };
  if (linkedRef !== LIVE_REF)
    return {
      ok: false,
      error: `Refusing: the linked project is ${linkedRef}, not live's (${LIVE_REF}).`,
    };
  return {
    ok: true,
    label: "live",
    url: `https://${linkedRef}.supabase.co`,
    key: null,
    ref: linkedRef,
  };
}

/** A LINE Login channel ID: its digits, 10 of them, else null. */
export function cleanChannelId(raw: string): string | null {
  const id = raw.replace(/\D/g, "");
  return /^\d{10}$/.test(id) ? id : null;
}

/**
 * A Channel secret: 32 hex characters. Terminals can wrap pasted text in
 * bracketed-paste markers ("\x1b[200~…\x1b[201~"), which would corrupt it,
 * so only hex characters are kept, then the shape is checked.
 */
export function cleanSecret(raw: string): string | null {
  const secret = raw
    .replace(/\x1b\[20[01]~/g, "")
    .replace(/[^0-9a-fA-F]/g, "")
    .toLowerCase();
  return /^[0-9a-f]{32}$/.test(secret) ? secret : null;
}

type AdminError = { message?: string } | null;
type Provider = { provider_type?: string; identifier?: string; enabled?: boolean };

/** The part of Supabase's Auth admin API the script uses. */
export type CustomProviders = {
  getProvider(id: string): Promise<{ data: Provider | null; error: AdminError }>;
  deleteProvider(id: string): Promise<{ error: AdminError }>;
  createProvider(spec: Record<string, unknown>): Promise<{
    data: Provider | null;
    error: AdminError;
  }>;
};

export type RunDeps = {
  argv: readonly string[];
  env: Env;
  /** The linked project's ref (supabase/.temp/project-ref), or null. */
  linkedRef: () => string | null;
  /** The live project's service key, from the Supabase CLI. */
  liveKey: (ref: string) => string;
  ask: (question: string, hidden: boolean) => Promise<string>;
  providers: (url: string, key: string) => CustomProviders;
  print: (line: string) => void;
};

/** Creates (or recreates) the provider. Answers the exit code. */
export async function run(deps: RunDeps): Promise<number> {
  const parsed = parseArgs(deps.argv);
  if (!parsed.ok) return fail(deps, parsed.error);
  const where = resolveTarget(parsed.target, deps.env, deps.linkedRef());
  if (!where.ok) return fail(deps, where.error);

  if (where.label === "live") {
    deps.print(`Target: the LIVE project ${where.ref}.`);
    const typed = (await deps.ask(CONFIRM_LIVE, false)).trim();
    if (typed !== where.ref)
      return fail(deps, "That isn't the live project's ref. Nothing changed.");
  }

  const channelId = cleanChannelId(await deps.ask("LINE Login channel ID: ", false));
  if (!channelId)
    return fail(deps, "A LINE Login channel ID is 10 digits. Nothing changed.");
  const secret = cleanSecret(await deps.ask("LINE Channel secret: ", true));
  if (!secret)
    return fail(
      deps,
      "That doesn't look like a Channel secret (32 hex characters). Nothing changed.",
    );
  // Anything printed from here on passes through hide(): a provider's error
  // could echo what it was sent.
  const hide = (text: string) => text.replace(new RegExp(secret, "gi"), "[secret]");

  let key: string;
  if (where.label === "live") {
    try {
      key = deps.liveKey(where.ref);
    } catch {
      // The CLI's output (or a parser's error about it) holds keys: never printed.
      return fail(deps, "Couldn't read the live project's service key from the Supabase CLI (its output is not printed). Nothing changed.");
    }
  } else key = where.key;

  // A call that throws (a network error, say) rather than answering an
  // error gets a fixed message: what it carries is never printed.
  const threw = (step: string) =>
    fail(deps, `Couldn't ${step} (the error is not printed: it could hold what was sent). Nothing more was done.`);

  let providers: CustomProviders;
  let existing: Awaited<ReturnType<CustomProviders["getProvider"]>>;
  try {
    providers = deps.providers(where.url, key);
    existing = await providers.getProvider(IDENTIFIER);
  } catch {
    return threw("read the existing provider");
  }
  if (existing.data) {
    let removed: Awaited<ReturnType<CustomProviders["deleteProvider"]>>;
    try {
      removed = await providers.deleteProvider(IDENTIFIER);
    } catch {
      return threw("remove the existing provider");
    }
    if (removed.error)
      return fail(deps, hide(`Couldn't remove the existing provider: ${removed.error.message ?? ""}`));
    deps.print(`Removed the existing ${IDENTIFIER} (${existing.data.provider_type}).`);
  }

  let created: Awaited<ReturnType<CustomProviders["createProvider"]>>;
  try {
    created = await providers.createProvider({
      provider_type: "oauth2",
      identifier: IDENTIFIER,
      name: "LINE",
      client_id: channelId,
      client_secret: secret,
      authorization_url: "https://access.line.me/oauth2/v2.1/authorize",
      token_url: "https://api.line.me/oauth2/v2.1/token",
      userinfo_url: "https://api.line.me/oauth2/v2.1/userinfo",
      // `openid` is needed for userinfo, which returns sub (the LINE user
      // ID), name and picture. Add `email` once LINE approves the email
      // permission for the channel.
      scopes: ["openid", "profile"],
      pkce_enabled: true,
      email_optional: true,
      enabled: true,
    });
  } catch {
    return threw("create the provider");
  }
  const { data, error } = created;
  if (error || !data)
    return fail(deps, hide(`Couldn't create the provider: ${error?.message ?? "no answer"}`));
  deps.print(
    `Created ${data.identifier}: type ${data.provider_type}, ${data.enabled ? "enabled" : "disabled"}, on ${where.label} (${where.url}).`,
  );
  return 0;
}

function fail(deps: RunDeps, message: string): number {
  deps.print(message);
  return 1;
}
