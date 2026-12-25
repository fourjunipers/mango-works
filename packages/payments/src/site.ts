import { PaymentsSetupError } from "./errors";

/**
 * Where the pretend provider may run. PAYMENTS_ENVIRONMENT is a server
 * setting, never a shop's: "live" on the real site, and one of NOT_LIVE
 * elsewhere (as PAPERS_ENVIRONMENT is for the papers). Unset means no: a
 * forgotten setting stops pretend payments, it never lets them pass for
 * real ones.
 *
 * A wrong word alone doesn't open it either: a site that holds a real
 * payment key, or prints real papers, is a real site whatever it is called.
 */
type Env = Record<string, string | undefined>;

const NOT_LIVE = ["local", "test", "preview", "staging"];
/** Wherever in a value it begins: in quotes, after a space or "Bearer ". */
const REAL_KEY = /(^|[^A-Za-z0-9])(sk|rk|pk)_live_/;

export function pretendMayRunHere(env: Env = process.env): boolean {
  return (
    NOT_LIVE.includes(env.PAYMENTS_ENVIRONMENT ?? "") &&
    env.PAPERS_ENVIRONMENT !== "live" &&
    !Object.values(env).some((value) => REAL_KEY.test(value ?? ""))
  );
}

export function refusePretendOnRealSite(env: Env = process.env): void {
  if (!pretendMayRunHere(env)) throw new PaymentsSetupError("pretend_not_here");
}
