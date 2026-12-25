/**
 * What would load or switch on the pretend Google Drive (pretend-drive.mjs;
 * file storage part 1) inside a running app, and what names its module. Used
 * by pretend-drive-guard.test.mts and by
 * packages/db/built/platform-files.built.test.mts after a real build. Test
 * code only.
 *
 * A pretend Drive in a deployed app would hand a shop's passports to a file
 * on the server and call it Google: it must never be loadable there.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/** Split, so this file and its users can say them without naming them. */
export const PRETEND_SWITCHES = [
  ["MW_BUILT_APP_", "PRETEND_DRIVE"].join(""),
  ["MW_PRETEND_", "DRIVE_FILE"].join(""),
];
/** The module, and the look of the codes only it answers. */
export const PRETEND_MODULE = ["pretend-", "drive"].join("");
export const PRETEND_CODE = ["mw", "drive."].join("");

const read = (root: string, path: string) => {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return "";
  }
};

/** The files among `files` (paths under `root`) that name one of `names`. */
export const filesNamingAny = (root: string, files: string[], names: string[]) =>
  files.filter((path) => {
    const text = read(root, path);
    return names.some((name) => text.includes(name));
  });

/**
 * Every file of a built app's output that names a switch or the look of its
 * codes (both stand inside the module, so a bundle that held it would hold
 * them), or the module itself. One file may name the module: the build's
 * type-check cache (cache/.tsbuildinfo), which lists every file TypeScript
 * read, the tests among them; it is never served and holds no code.
 */
export function pretendDriveInBuild(nextDir: string): string[] {
  const inside = [...PRETEND_SWITCHES, PRETEND_CODE];
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const text = readFileSync(path).toString("latin1");
        const shown = relative(nextDir, path).replaceAll("\\", "/");
        const names = shown === "cache/.tsbuildinfo" ? inside : [...inside, PRETEND_MODULE];
        if (names.some((name) => text.includes(name))) found.push(shown);
      }
    }
  };
  walk(nextDir);
  return found;
}
