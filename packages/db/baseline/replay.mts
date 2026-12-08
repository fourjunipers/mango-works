// A fresh local Supabase replay of every migration, for the baseline
// (make.mts) to be dumped from. It never touches staging or live: it runs the
// Supabase CLI against a throwaway workdir with its own project id and ports,
// so it never shares a database or a port with the repo's own local stack.
//
// The workdir holds a copy of supabase/config.toml with the project id, the
// ports and the seed switched off (a replay holds only what the migrations
// write), the migrations as git stores them (LF), and the email templates the
// config names.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asCommitted } from "../migrate/files.mts";

export const REPO = join(import.meta.dirname, "../../..");

/** The ports supabase/config.toml uses, each moved to base + its offset. */
const PORTS: [key: RegExp, offset: number][] = [
  [/^(\[api\][\s\S]*?^port = )54321$/m, 1],
  [/^(\[db\][\s\S]*?^port = )54322$/m, 2],
  [/^(shadow_port = )54320$/m, 0],
  [/^(\[db\.pooler\][\s\S]*?^port = )54329$/m, 9],
  [/^(\[studio\][\s\S]*?^port = )54323$/m, 3],
  [/^(\[local_smtp\][\s\S]*?^port = )54324$/m, 4],
  [/^(inspector_port = )8083$/m, 83],
  [/^(\[analytics\][\s\S]*?^port = )54327$/m, 7],
];

export type Replay = {
  projectId: string;
  workdir: string;
  dbPort: number;
  /** The replay database's container (pg_dump runs inside it). */
  container: string;
  url: string;
};

export function replayConfig(
  config: string,
  projectId: string,
  portBase: number,
): string {
  let out = config.replace(
    /^project_id = ".*"$/m,
    `project_id = "${projectId}"`,
  );
  for (const [key, offset] of PORTS) {
    if (!key.test(out))
      throw new Error(`supabase/config.toml: no port matches ${key}`);
    out = out.replace(key, `$1${portBase + offset}`);
  }
  // A replay holds what the migrations write and nothing else.
  out = out.replace(/^(\[db\.seed\]\n(?:#.*\n)*enabled = )true$/m, "$1false");
  if (!/^\[db\.seed\]\n(?:#.*\n)*enabled = false$/m.test(out))
    throw new Error("supabase/config.toml: could not switch the seed off");
  return out;
}

export function prepareReplay(projectId: string, portBase: number): Replay {
  if (!/^[a-z0-9_]+$/.test(projectId))
    throw new Error("the project id is lower case letters, digits and _");
  const workdir = join(tmpdir(), `mw-baseline-${projectId}`);
  const sb = join(workdir, "supabase");
  rmSync(join(sb, "migrations"), { recursive: true, force: true });
  mkdirSync(join(sb, "migrations"), { recursive: true });
  mkdirSync(join(sb, "templates"), { recursive: true });
  const config = readFileSync(join(REPO, "supabase/config.toml"), "utf8");
  writeFileSync(
    join(sb, "config.toml"),
    replayConfig(config.replace(/\r\n/g, "\n"), projectId, portBase),
  );
  for (const f of readdirSync(join(REPO, "supabase/migrations")))
    if (f.endsWith(".sql"))
      writeFileSync(
        join(sb, "migrations", f),
        asCommitted(readFileSync(join(REPO, "supabase/migrations", f))),
      );
  for (const f of readdirSync(join(REPO, "supabase/templates")))
    copyFileSync(join(REPO, "supabase/templates", f), join(sb, "templates", f));
  const dbPort = portBase + 2;
  return {
    projectId,
    workdir,
    dbPort,
    container: `supabase_db_${projectId}`,
    url: `postgresql://postgres:postgres@127.0.0.1:${dbPort}/postgres`,
  };
}

/** The services the replay needs: the database, and auth for its schema. Same as CI. */
const EXCLUDED =
  "studio,imgproxy,edge-runtime,logflare,vector,realtime,storage-api,postgres-meta,supavisor";

function supabase(args: string[], workdir: string): void {
  execFileSync("npx", ["supabase", ...args, "--workdir", workdir], {
    cwd: REPO,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

/** Start the replay's stack, then reset it: every migration replayed on an empty database. */
export function startReplay(r: Replay): void {
  supabase(["start", "-x", EXCLUDED], r.workdir);
  supabase(["db", "reset", "--local", "--no-seed"], r.workdir);
}

/** Stop the replay's stack. Its volume is kept (no --no-backup). */
export function stopReplay(r: Replay): void {
  supabase(["stop"], r.workdir);
}
