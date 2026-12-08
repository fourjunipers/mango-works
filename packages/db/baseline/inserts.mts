// Which tables migrations write rows into at the top level (outside any
// function body): the baseline's reference tables come from these. The lexer
// is the runner's (migrate/scan.mts), so a body, string or comment never
// counts.
import { splitTopLevel } from "../migrate/scan.mts";

/** A top-level statement that writes rows, and the table it names. */
export type RowWrite = { verb: string; table: string; line: number };

const WRITE =
  /^(?:with\b[\s\S]*?\)\s*)?(insert\s+into|update|delete\s+from|copy|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)/i;

export function topLevelRowWrites(sql: string): RowWrite[] {
  const out: RowWrite[] = [];
  for (const s of splitTopLevel(sql)) {
    const m = WRITE.exec(s.text);
    if (!m) continue;
    const table = m[2].toLowerCase();
    out.push({
      verb: m[1].toLowerCase().replace(/\s+/g, " "),
      table: table.includes(".") ? table : `public.${table}`,
      line: s.line,
    });
  }
  return out;
}
