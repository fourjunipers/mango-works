// What a source file takes from @mango/db/signer (Neon step 5.7; the 5.6
// review's point 4), for the admin pages' pin tests: each page may take
// signingKid() and nothing else. Every form is listed, in either quote:
//
//   import { a, type B, c as d } from "…"   "a", "type B", "c as d"
//   import type { B } from "…"              "type B"
//   import * as s from "…"                  "* as s"
//   import s from "…"                       "default as s"
//   import s, { a } / s, * as t from "…"    "default as s", then the rest
//   import "…"                              "side effect"
//   import("…")                             "dynamic import"
//   export { a } / export * from "…"        "export a", "export *"
//   require("…")                            "require"
//
// A pin test expects exactly ["signingKid"], so any other form fails it.

// The quote is a named group: a numbered one would count the patterns' own.
const SIGNER = String.raw`(?<q>["'])@mango\/db\/signer\k<q>`;

// A clause holds no quote, so a match can't run on past another module's name.
const STATIC = new RegExp(
  String.raw`\bimport\s+(type\s+)?([^;"']*?)\s*from\s*${SIGNER}`,
  "g",
);
const REEXPORT = new RegExp(
  String.raw`\bexport\s+(type\s+)?([^;"']*?)\s*from\s*${SIGNER}`,
  "g",
);
const BARE = new RegExp(String.raw`\bimport\s*${SIGNER}`, "g");
const DYNAMIC = new RegExp(String.raw`\bimport\s*\(\s*${SIGNER}\s*\)`, "g");
const REQUIRE = new RegExp(String.raw`\brequire\s*\(\s*${SIGNER}\s*\)`, "g");

const named = (list: string, prefix: string) =>
  list
    .split(",")
    .map((n) => n.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .map((n) => prefix + n);

/** The parts of one static import's clause, as the list above names them. */
function clauseParts(clause: string, typeOnly: boolean): string[] {
  const parts: string[] = [];
  const text = clause.trim();
  // A default name comes first, before a comma, `{` or `*`.
  const head = text.split(/[,{*]/)[0].trim();
  if (head) parts.push(`default as ${head}`);
  const star = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(text);
  if (star) parts.push(`* as ${star[1]}`);
  const brace = /\{([^}]*)\}/.exec(text);
  if (brace) parts.push(...named(brace[1], typeOnly ? "type " : ""));
  return parts;
}

export function signerImports(source: string): string[] {
  const found: { at: number; parts: string[] }[] = [];
  for (const m of source.matchAll(STATIC))
    found.push({ at: m.index, parts: clauseParts(m[2], !!m[1]) });
  for (const m of source.matchAll(REEXPORT)) {
    const clause = m[2].trim();
    const brace = /^\{([^}]*)\}$/.exec(clause);
    found.push({
      at: m.index,
      parts: brace
        ? named(brace[1], m[1] ? "export type " : "export ")
        : [`export ${clause.replace(/\s+/g, " ")}`],
    });
  }
  for (const m of source.matchAll(BARE))
    found.push({ at: m.index, parts: ["side effect"] });
  for (const m of source.matchAll(DYNAMIC))
    found.push({ at: m.index, parts: ["dynamic import"] });
  for (const m of source.matchAll(REQUIRE))
    found.push({ at: m.index, parts: ["require"] });
  return found.sort((a, b) => a.at - b.at).flatMap((f) => f.parts);
}
