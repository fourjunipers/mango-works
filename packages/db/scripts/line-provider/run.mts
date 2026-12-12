/**
 * Creates (or recreates) LINE sign-in as a plain OAuth2 custom provider
 * ("custom:line") in Supabase Auth (neon-move-plan.md row 5.5; the logic and
 * the targets are in ./core.mts). Supabase-only: it goes in stage 10.
 *
 * Each brand has its own LINE Login channel (under one LINE provider), so
 * the channel ID is asked for on every run. From the repo root:
 *
 *   node --env-file=apps/platform/.env.local packages/db/scripts/line-provider/run.mts --target local
 *   node --env-file=apps/platform/.env.local packages/db/scripts/line-provider/run.mts --target platform-staging
 *   node packages/db/scripts/line-provider/run.mts --target marketplace-live --yes-live
 *
 * The last is the LIVE project (the one `npx supabase link` linked): it asks
 * for the project's ref to be typed back before anything else, and takes
 * its key from the Supabase CLI, signed in with `npx supabase login`. The
 * Channel secret is read at a hidden prompt and never printed.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import readline from "node:readline";
import { createClient } from "@supabase/supabase-js";
import { run, type CustomProviders } from "./core.mts";

const ROOT = join(import.meta.dirname, "../../../..");

function linkedRef(): string | null {
  try {
    return readFileSync(join(ROOT, "supabase/.temp/project-ref"), "utf8").trim();
  } catch {
    return null;
  }
}

/** The live service key, from the CLI. Its output is never printed or put in an error. */
function liveKey(ref: string): string {
  const out = execFileSync(
    "npx",
    ["supabase", "projects", "api-keys", "--project-ref", ref, "--reveal", "-o", "json"],
    { cwd: ROOT, encoding: "utf8", shell: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  let keys: { name?: string; api_key?: string }[];
  try {
    keys = JSON.parse(out.slice(out.indexOf("[")));
  } catch {
    throw new Error("unreadable");
  }
  const key = keys.find((k) => k.name === "service_role")?.api_key;
  if (!key) throw new Error("no service_role key");
  return key;
}

function ask(question: string, hidden: boolean): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    if (hidden) {
      // Echo the question, never what is typed.
      (rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = (
        text,
      ) => {
        if (text.includes(question)) process.stdout.write(text);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

function providers(url: string, key: string): CustomProviders {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).auth.admin.customProviders as unknown as CustomProviders;
}

process.exitCode = await run({
  argv: process.argv.slice(2),
  env: process.env,
  linkedRef,
  liveKey,
  ask,
  providers,
  print: (line) => console.log(line),
});
