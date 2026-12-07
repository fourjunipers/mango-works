// The migration runner's command line. From the repository root:
//
//   npm run migrate -- --target local|staging|live [--dry-run]
//   npm run migrate -- checksums
//
// A target is always named: there is no default. How-to:
// docs/platform/migration-runner.md.
import { join } from "node:path";
import { readFolder } from "./files.mts";
import { redact } from "./redact.mts";
import { neonCheckEndpoint } from "./refresh.mts";
import { run } from "./runner.mts";
import {
  assertLiveOnMain,
  parseTarget,
  TARGETS,
  type Target,
} from "./targets.mts";

const REPO = join(import.meta.dirname, "../../..");
const MIGRATIONS = join(REPO, "supabase/migrations");
const NEON_ONLY = join(REPO, "supabase/neon-only");
const BASELINE = join(REPO, "supabase/baseline");

const USAGE = `usage:
  npm run migrate -- --target ${TARGETS.join("|")} [--dry-run]
  npm run migrate -- checksums

  --target   where to apply: local (MIGRATE_LOCAL_DATABASE_URL), staging or live
             (NEON_<TARGET>_DATABASE_URL, _API_KEY, _PROJECT_ID, _BRANCH_ID). No default.
  --dry-run  list what would apply; change nothing.
  checksums  print every supabase/migrations file's version, name and checksum (for a baseline's list).`;

/** Every value the environment holds for the runner, and each address's password: never printed. */
function envSecrets(env: NodeJS.ProcessEnv): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (
      !v ||
      !(
        k === "MIGRATE_LOCAL_DATABASE_URL" ||
        /^NEON_[A-Z]+_(DATABASE_URL|API_KEY)$/.test(k)
      )
    )
      continue;
    out.push(v);
    try {
      const p = decodeURIComponent(new URL(v).password);
      if (p) out.push(p);
    } catch {
      // not an address
    }
  }
  return out;
}

function parseArgs(
  argv: string[],
):
  | { command: "run"; target: string; dryRun: boolean }
  | { command: "checksums" } {
  if (argv.length === 1 && argv[0] === "checksums")
    return { command: "checksums" };
  let target: string | undefined;
  let dryRun = false;
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--target") target = argv[++k];
    else if (a.startsWith("--target=")) target = a.slice("--target=".length);
    else throw new UsageError(`unknown argument: ${a}`);
  }
  if (!target)
    throw new UsageError("name the target with --target (there is no default)");
  if (!(TARGETS as string[]).includes(target))
    throw new UsageError(`unknown target: ${target}`);
  return { command: "run", target, dryRun };
}

class UsageError extends Error {}

async function main(): Promise<number> {
  const secrets = envSecrets(process.env);
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.command === "checksums") {
      const list = readFolder(MIGRATIONS, "migrations").map((f) => ({
        version: f.version,
        name: f.name,
        checksum: f.checksum,
      }));
      process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
      return 0;
    }
    assertLiveOnMain(args.target as Target["name"], REPO);
    const target = parseTarget(args.target, process.env);
    secrets.push(...target.secrets);
    if (target.neon) await neonCheckEndpoint(target.neon);
    await run({
      target,
      migrationsDir: MIGRATIONS,
      neonOnlyDir: NEON_ONLY,
      baselineDir: BASELINE,
      requireBaseline: true,
      dryRun: args.dryRun,
      log: (line) => console.log(redact(line, secrets)),
    });
    return 0;
  } catch (e) {
    const message = redact((e as Error).message, secrets);
    if (e instanceof UsageError) {
      console.error(`${message}\n\n${USAGE}`);
      return 2;
    }
    console.error(`migrate: ${message}`);
    return 1;
  }
}

process.exitCode = await main();
