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

/** Whether the Neon proof runs: every key set. */
export function neonProofEnv(
  env: Record<string, string | undefined>,
): boolean {
  return NEON_PROOF_KEYS.every((k) => Boolean(env[k]));
}
