import type { Target } from "./targets.mts";
export type RunOptions = {
  target: Target;
  migrationsDir: string;
  neonOnlyDir: string;
  baselineDir: string | null;
  requireBaseline: boolean;
  dryRun: boolean;
  log: (line: string) => void;
  refresh?: () => Promise<void>;
  lockTimeoutMs?: number;
};
export type RunResult = { applied: string[]; baselineLoaded: boolean; refreshed: boolean; plan: string[] };
export const HISTORY_SCHEMA = "migration_history";
export const LOCK_KEY = 7170407;
export async function run(_opts: RunOptions): Promise<RunResult> {
  throw new Error("not built");
}
