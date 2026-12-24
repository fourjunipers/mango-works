/**
 * Whether papers are real here. Server settings, never a shop's:
 *
 * PAPERS_ENVIRONMENT   "live" (exactly) prints papers without TEST across
 *                      them. Anything else, or unset, prints TEST: a
 *                      forgotten setting makes a paper nobody can use, never
 *                      a test paper that looks real.
 * PAPERS_SAMPLE_ROUTE  "on" opens /api/papers/sample, which draws one
 *                      invented paper: how we see that the fonts load in a
 *                      built app and on Netlify. Open only where
 *                      PAPERS_ENVIRONMENT names a place that isn't live
 *                      (NOT_LIVE); a missing setting means closed.
 */
type Env = Record<string, string | undefined>;

const NOT_LIVE = ["local", "test", "preview", "staging"];

export function papersAreLive(env: Env = process.env): boolean {
  return env.PAPERS_ENVIRONMENT === "live";
}

export function sampleRouteIsOn(env: Env = process.env): boolean {
  return (
    env.PAPERS_SAMPLE_ROUTE === "on" &&
    NOT_LIVE.includes(env.PAPERS_ENVIRONMENT ?? "")
  );
}
