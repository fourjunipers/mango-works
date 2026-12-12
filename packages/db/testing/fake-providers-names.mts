/**
 * What would load or switch on the fake Google and LINE token endpoints
 * (built-app-providers.mjs; Neon step 4.7), and two finders: files that name
 * them, and the files of a built app's output (.next) that do. Used by
 * fake-providers-guard.test.mts and by packages/db/built/*.built.test.mts
 * after each real build. Test code only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/** Split, so this file and its users can say them without naming them. */
export const FAKE_PROVIDER_NAMES = [
  ["built-app-", "providers"].join(""),
  ["MW_BUILT_APP_", "FAKE_PROVIDERS"].join(""),
  ["mw", "fake."].join(""),
];

const names = (text: string) => FAKE_PROVIDER_NAMES.some((name) => text.includes(name));

/** The files among `files` (paths under `root`) that name one of the names. */
export function filesNaming(root: string, files: string[]): string[] {
  return files.filter((path) => {
    try {
      return names(readFileSync(join(root, path), "utf8"));
    } catch {
      return false;
    }
  });
}

/**
 * Every file of a built app's output (`<app>/.next`, the build's cache
 * included) that names one of the names, as paths under that folder.
 */
export function buildOutputNaming(nextDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && names(readFileSync(path).toString("latin1")))
        found.push(relative(nextDir, path).replaceAll("\\", "/"));
    }
  };
  walk(nextDir);
  return found;
}
