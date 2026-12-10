// The keys neon.proof.test.mts needs, read from an env file that is never
// committed (docs/platform/migration-runner.md › Running the proof again).

export const NEON_PROOF_KEYS = [
  "NEON_STAGING_DATABASE_URL",
  "NEON_STAGING_API_KEY",
  "NEON_STAGING_PROJECT_ID",
  "NEON_STAGING_BRANCH_ID",
  "NEON_PROOF_JWT_PRIVATE_KEY",
  "NEON_PROOF_JWT_KID",
] as const;

/**
 * Whether the Neon proof runs. None of its keys set: false, a skip (CI, and
 * any checkout without the env file). Every one set: true. Some set, or one
 * empty: throws, naming the first key missing and never a value, because an
 * env file set in part is a mistake that a skip would hide.
 */
export function neonProofEnv(
  env: Record<string, string | undefined>,
): boolean {
  const set = (k: string) => (env[k] ?? "").trim() !== "";
  const some = NEON_PROOF_KEYS.filter(set);
  if (some.length === 0) return false;
  const missing = NEON_PROOF_KEYS.find((k) => !set(k));
  if (missing)
    throw new Error(
      `the Neon proof's env is set in part: ${missing} is missing or empty`,
    );
  return true;
}
