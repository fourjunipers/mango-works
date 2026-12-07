// Finds transaction control at the top level of a SQL file: the runner wraps
// each file in its own transaction, so a file may not begin, commit or roll
// back one itself. A small lexer, not a parser: it skips comments (nested
// block comments too), strings (standard, E'…' with backslash escapes,
// U&'…'), quoted identifiers and dollar-quoted bodies, splits what is left on
// `;`, and looks at how each statement starts.
//
// What it does not see, Postgres refuses at run time inside the file's
// transaction: a COMMIT inside a DO block or a procedure (2D000), a statement
// that cannot run in a transaction block (25001).

export type Statement = { text: string; line: number };
export type Finding = { line: number; statement: string; reason: string };

const IDENT = /[A-Za-z0-9_$\u0080-￿]/;
const TAG = /^\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/;

/** The file's top-level statements, with comments removed and every string,
 * quoted identifier and body replaced by a placeholder. */
export function splitTopLevel(sql: string): Statement[] {
  const out: Statement[] = [];
  let text = "";
  let start = -1; // line of the statement's first code character
  let line = 1;
  let i = 0;
  const n = sql.length;

  const advance = (to: number) => {
    for (let k = i; k < to && k < n; k++) if (sql[k] === "\n") line++;
    i = Math.min(to, n);
  };
  const begin = () => {
    if (start < 0) start = line;
  };
  const flush = () => {
    if (text.trim()) out.push({ text: text.trim(), line: start });
    text = "";
    start = -1;
  };

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    const prev = i > 0 ? sql[i - 1] : "";

    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      advance(end < 0 ? n : end);
      text += " ";
      continue;
    }
    if (c === "/" && next === "*") {
      let depth = 1;
      let k = i + 2;
      while (k < n && depth > 0) {
        if (sql[k] === "/" && sql[k + 1] === "*") {
          depth++;
          k += 2;
        } else if (sql[k] === "*" && sql[k + 1] === "/") {
          depth--;
          k += 2;
        } else k++;
      }
      if (depth > 0)
        throw new Error(`line ${line}: a block comment is never closed`);
      advance(k);
      text += " ";
      continue;
    }
    if (c === "'") {
      begin();
      // E'…' (or e'…') allows backslash escapes; the E must stand alone.
      const escapes =
        (prev === "E" || prev === "e") && !(i > 1 && IDENT.test(sql[i - 2]));
      let k = i + 1;
      for (;;) {
        if (k >= n) throw new Error(`line ${line}: a string is never closed`);
        if (escapes && sql[k] === "\\") k += 2;
        else if (sql[k] === "'" && sql[k + 1] === "'") k += 2;
        else if (sql[k] === "'") break;
        else k++;
      }
      advance(k + 1);
      text += "''";
      continue;
    }
    if (c === '"') {
      begin();
      let k = i + 1;
      for (;;) {
        if (k >= n)
          throw new Error(`line ${line}: a quoted identifier is never closed`);
        if (sql[k] === '"' && sql[k + 1] === '"') k += 2;
        else if (sql[k] === '"') break;
        else k++;
      }
      advance(k + 1);
      text += '""';
      continue;
    }
    if (c === "$" && !(prev && IDENT.test(prev))) {
      const m = TAG.exec(sql.slice(i, i + 200));
      if (m) {
        begin();
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        if (end < 0)
          throw new Error(
            `line ${line}: a body opened with ${tag} is never closed`,
          );
        advance(end + tag.length);
        text += "$$";
        continue;
      }
    }
    if (c === ";") {
      advance(i + 1);
      flush();
      continue;
    }
    if (!/\s/.test(c)) begin();
    text += c;
    advance(i + 1);
  }
  flush();
  return out;
}

const words = (text: string) => text.toLowerCase().match(/[a-z_]+/g) ?? [];

/** Each top-level statement that begins, ends or steps inside a transaction. */
export function transactionControl(sql: string): Finding[] {
  const found: Finding[] = [];
  for (const s of splitTopLevel(sql)) {
    const w = words(s.text);
    const [a, b] = w;
    let reason: string | null = null;
    if (
      a &&
      [
        "begin",
        "commit",
        "end",
        "rollback",
        "abort",
        "savepoint",
        "release",
      ].includes(a)
    )
      reason = a;
    else if (a === "start" && b === "transaction") reason = "start transaction";
    else if (a === "prepare" && b === "transaction")
      reason = "prepare transaction";
    else {
      // A SQL-standard function body (begin atomic … end) holds its own `;`s,
      // so this split cannot follow it: refused, write the body as a string.
      const at = w.findIndex((x, k) => x === "begin" && w[k + 1] === "atomic");
      if (at >= 0)
        reason = "begin atomic (write the function body as a string)";
    }
    if (reason)
      found.push({ line: s.line, statement: s.text.slice(0, 60), reason });
  }
  return found;
}
