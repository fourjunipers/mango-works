// The switch on, for a test of the real factories' Neon side against the
// new stack (neon-move-plan.md, stage 5 build outline, row 5.1). Test code
// only; exported through @mango/db/testing.
//
// The one file of the harness that names the site's key variable: ESLint's
// `mango/signer-only` lets it (packages/db/eslint.config.mjs), and only for
// handing the site's signer the stack's own throwaway key A, which the
// stack's PostgREST trusts. Never a site's key.
import { newStack, readStackKeys } from "./stack.mts";

/**
 * What a test puts in the environment to run the real factories' Neon side
 * against the new stack: the switch on, the Data API's address (the
 * harness's proxy under /rest/v1, which the suites' global setup starts)
 * and the stack's key A as the site's signing key, so `@mango/db/signer`
 * signs tokens the stack trusts.
 */
export function dataPathEnv(env: NodeJS.ProcessEnv = process.env) {
  return {
    NEXT_PUBLIC_MW_SIGN_IN: "better-auth",
    MW_DATA_API_URL: `${newStack(env).apiUrl}/rest/v1`,
    MW_JWT_PRIVATE_KEY: readStackKeys(env).signingText,
  };
}

/**
 * The public key set a built app's prebuild writes and serves (neon-move-plan.md
 * §8b.9 row 4.1), as MW_JWKS: the stack's own public set (keys A and B), so a
 * built app under test (testing/built-app.mts, step 5.2) serves the set its
 * tokens are checked by. The prebuild refuses MW_JWT_PRIVATE_KEY without it.
 */
export function servedKeySetEnv(env: NodeJS.ProcessEnv = process.env) {
  return {
    MW_JWKS: JSON.stringify({ version: "v1", keys: readStackKeys(env).jwks.keys }),
  };
}
