// Runs the repo's migration runner on the trial database: --target staging,
// with the environment of runner-env.mts (the four NEON_STAGING_* lines from
// Mark's trial file, nothing else of the kind). Extra args pass through.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ROOT } from "./env.mts";
import { runnerEnv } from "./runner-env.mts";
const r = spawnSync(process.execPath, [join(ROOT, "packages/db/migrate/cli.mts"), "--target", "staging", ...process.argv.slice(2)], {
  cwd: ROOT,
  env: runnerEnv(),
  stdio: "inherit",
});
process.exitCode = r.status ?? 1;
