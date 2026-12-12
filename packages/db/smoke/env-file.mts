// The smoke runner's env file (neon-move-plan.md, stage 5 build outline,
// row 5.6): never committed (the root .gitignore's .env*), read and parsed
// inside try, and reported as yes or no only. Nothing here prints a value,
// a variable's name or an error's text: a parser's error can quote the
// line it choked on.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export type SmokeEnvFile =
  { ok: true; entries: Record<string, string> } | { ok: false };

export function readSmokeEnvFile(
  path: string,
  log: (line: string) => void,
): SmokeEnvFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    log("env file read: no");
    return { ok: false };
  }
  log("env file read: yes");
  let entries: Record<string, string>;
  try {
    entries = { ...parseEnv(text.replace(/^\uFEFF/, "")) } as Record<
      string,
      string
    >;
  } catch {
    log("env file parsed: no");
    return { ok: false };
  }
  const ok = Object.keys(entries).length > 0;
  log(`env file parsed: ${ok ? "yes" : "no"}`);
  return ok ? { ok: true, entries } : { ok: false };
}
