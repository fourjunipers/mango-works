/**
 * A paper read from the database, checked before anything is drawn. **What a
 * right paper is depends on its version**: this looks at `template_version`
 * alone and leaves the rest to that version's own check
 * (templates/v1/check.ts), so a field that version 2 brings can never make a
 * version 1 paper unreadable.
 */
import type { Paper } from "./content";
import { PaperContentError } from "./errors";
import { templates, type TemplateVersion } from "./templates/index";

export { PaperContentError };

export function parsePaper(
  value: unknown,
  versions: Readonly<Record<number, TemplateVersion>> = templates,
): Paper {
  return versionOf(value, versions).read(value);
}

/** The version a paper is frozen with. Throws if it is none of ours. */
export function versionOf(
  value: unknown,
  versions: Readonly<Record<number, TemplateVersion>>,
): TemplateVersion {
  const number =
    value && typeof value === "object" && "template_version" in value
      ? value.template_version
      : null;
  if (typeof number !== "number" || !Object.hasOwn(versions, number))
    throw new PaperContentError(["template_version: not one we have"]);
  return versions[number]!;
}
