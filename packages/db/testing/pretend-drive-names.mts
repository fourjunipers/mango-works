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

/** Every file of a built app's output that names a switch, the module or its codes. */
export function pretendDriveInBuild(nextDir: string): string[] {
  const names = [...PRETEND_SWITCHES, PRETEND_MODULE, PRETEND_CODE];
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const text = readFileSync(path).toString("latin1");
        if (names.some((name) => text.includes(name))) found.push(relative(nextDir, path).replaceAll("\\", "/"));
      }
    }
  };
  walk(nextDir);
  return found;
}
