// The per-stack caller for SQL a database test writes by hand (a held
// booking, a race, a grant check), the SQL twin of priceWriterFetch() in
// stack.mts (neon-move-plan.md §8a point 7; PR 2e).
//
// On the new stack the 14 price-writing functions are not executable by
// `authenticated`: the platform's server calls them as `platform_server`,
// with the member's id in the token. So, on the new stack only, the one
// statement of a script that calls one of the 14 as a member runs as
// `platform_server` with the member's claims (their `sub` kept, `role` made
// `platform_server`), and the role and claims go back to what they were
// straight after it. Every other statement keeps its own role, so RLS and the
// refusals of `authenticated` are still tested as themselves. On Supabase the
// script is returned as written.
//
// "As a member" means: the role in force is `authenticated`, or the session's
// own (the superuser's) with claims whose role is `authenticated`, as the
// race files call. A call as `service_role`, `anon` or `platform_server`, or
// as the superuser with no member's claims, is left as it is.
//
// It never guesses: a script it can't read with certainty, and that calls one
// of the 14, is refused with an error that says why (a call inside a
// dollar-quoted body, claims it can't read, a session-level role, `\o`, a
// meta-command inside a statement other than \g, \gx or \gset, a call
// outside a transaction, ...). A name inside a string or a comment is not a
// call. \g, \gx and \gset end a statement as ";" does.
import { PRICE_WRITERS } from "./stack.mts";

const NAMES = PRICE_WRITERS.join("|");
/** A call of one of the 14, qualified as every script writes it. */
const CALL = new RegExp(`\\bplatform\\s*\\.\\s*(${NAMES})\\s*\\(`, "i");
/** Any call of one of the 14, however written (quoted, unqualified). */
const ANY_CALL = new RegExp(`\\b(${NAMES})"?\\s*\\(`, "i");

/** One statement of the script, or one psql meta-command line. */
type Piece = {
  kind: "sql" | "meta";
  /** The text as written, from the end of the piece before. */
  text: string;
  /** The SQL with strings and comments blanked out ("code" only). */
  code: string;
  /** The bodies of its dollar-quoted strings. */
  dollar: string[];
  /** A backslash outside a string, not at a statement's start. */
  innerMeta: boolean;
};

class Unsure extends Error {
  constructor(why: string) {
    super(
      `asStackCaller: this script calls one of the 14 price-writing functions, and ${why}; it can't be rewritten with certainty. Make the call through an explicit helper (asMember() in the platform's tests/db/helpers.ts).`,
    );
  }
}

function split(script: string): Piece[] {
  const pieces: Piece[] = [];
  let start = 0;
  let code = "";
  let dollar: string[] = [];
  let innerMeta = false;
  let atStart = true;
  let i = 0;
  const n = script.length;
  const push = (end: number, kind: Piece["kind"]) => {
    pieces.push({ kind, text: script.slice(start, end), code, dollar, innerMeta });
    start = end;
    code = "";
    dollar = [];
    innerMeta = false;
    atStart = true;
  };
  while (i < n) {
    const ch = script[i];
    const next = script[i + 1];
    if (atStart && /\s/.test(ch)) {
      i++;
      continue;
    }
    if (atStart && ch === "\\") {
      const eol = script.indexOf("\n", i);
      const end = eol === -1 ? n : eol + 1;
      code = script.slice(i, end).trim();
      push(end, "meta");
      i = end;
      continue;
    }
    atStart = false;
    if (ch === "-" && next === "-") {
      const eol = script.indexOf("\n", i);
      i = eol === -1 ? n : eol + 1;
      code += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (script[i] === "/" && script[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (script[i] === "*" && script[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth > 0) throw new Error("asStackCaller: an unterminated /* comment");
      code += " ";
      continue;
    }
    if (ch === "'") {
      const escapes = /[eE]/.test(script[i - 1] ?? "") && !/[A-Za-z0-9_]/.test(script[i - 2] ?? "");
      i++;
      for (;;) {
        if (i >= n) throw new Error("asStackCaller: an unterminated string");
        if (escapes && script[i] === "\\") i += 2;
        else if (script[i] === "'" && script[i + 1] === "'") i += 2;
        else if (script[i] === "'") break;
        else i++;
      }
      i++;
      code += "''";
      continue;
    }
    if (ch === '"') {
      const close = script.indexOf('"', i + 1);
      if (close === -1) throw new Error("asStackCaller: an unterminated quoted name");
      code += script.slice(i, close + 1);
      i = close + 1;
      continue;
    }
    if (ch === "$" && !/[A-Za-z0-9_$]/.test(script[i - 1] ?? "")) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(script.slice(i));
      if (tag) {
        const close = script.indexOf(tag[0], i + tag[0].length);
        if (close === -1) throw new Error("asStackCaller: an unterminated dollar quote");
        dollar.push(script.slice(i + tag[0].length, close));
        code += " $$ ";
        i = close + tag[0].length;
        continue;
      }
    }
    if (ch === "\\") {
      // \g, \gx and \gset end the statement as ";" does (psql sends it);
      // any other meta-command inside a statement is not read here.
      const eol = script.indexOf("\n", i);
      const end = eol === -1 ? n : eol + 1;
      if (/^\\(g|gx|gset)(\s|$)/.test(script.slice(i, end))) {
        push(i, "sql");
        code = script.slice(i, end).trim();
        push(end, "meta");
        i = end;
        continue;
      }
      innerMeta = true;
    }
    if (ch === ";") {
      code += ";";
      push(i + 1, "sql");
      i++;
      continue;
    }
    code += ch;
    i++;
  }
  if (script.slice(start).trim()) push(n, "sql");
  else if (start < n) pieces.push({ kind: "meta", text: script.slice(start), code: "", dollar: [], innerMeta: false });
  return pieces;
}

const UNKNOWN = Symbol("unknown claims");
type State = {
  inTransaction: boolean;
  /** The role set with `set local role`; null: the session's own. */
  role: string | null;
  /** The claims text, as set; null: none; UNKNOWN: set some way not read. */
  claims: string | null | typeof UNKNOWN;
};

const sqlText = (s: string) => `'${s.replaceAll("'", "''")}'`;

/**
 * The claims a set_config() or a `set` of request.jwt.claims sets, if it
 * does, and whether for the transaction (`local`) or the session.
 */
function claimsSet(
  piece: Piece,
): { value: string; local: boolean } | typeof UNKNOWN | undefined {
  if (!piece.text.includes("request.jwt.claims")) return undefined;
  const call =
    /^\s*select\s+set_config\(\s*'request\.jwt\.claims'\s*,\s*'((?:[^']|'')*)'\s*,\s*(true|false)\s*\)\s*;?\s*$/i.exec(
      stripComments(piece.text),
    );
  if (call)
    return { value: call[1].replaceAll("''", "'"), local: call[2].toLowerCase() === "true" };
  const set =
    /^\s*set\s+(local\s+|session\s+)?request\.jwt\.claims\s*(?:=|to)\s*'((?:[^']|'')*)'\s*;?\s*$/i.exec(
      stripComments(piece.text),
    );
  if (set)
    return { value: set[2].replaceAll("''", "'"), local: /^local/i.test(set[1] ?? "") };
  return UNKNOWN;
}

function stripComments(text: string): string {
  return text.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** What the script would run on this stack. */
export function asStackCaller(script: string, newStack: boolean): string {
  if (!newStack || !CALL.test(script)) return script;
  const pieces = split(script);
  const callsAnywhere = pieces.some(
    (p) => ANY_CALL.test(p.code) || p.dollar.some((d) => ANY_CALL.test(d)),
  );
  if (!callsAnywhere) return script; // only in strings or comments
  const unsure = (why: string): never => {
    throw new Unsure(why);
  };
  for (const p of pieces) {
    if (p.dollar.some((d) => ANY_CALL.test(d)))
      unsure("one of them is called inside a dollar-quoted body (a DO block or a function)");
    if (p.innerMeta) unsure("a psql meta-command sits inside a statement");
    if (p.kind === "meta" && /^\\o\b/.test(p.code))
      unsure("it redirects psql's output itself (\\o)");
    if (p.kind === "sql" && ANY_CALL.test(p.code) && !CALL.test(p.code))
      unsure("a call is not written as platform.<name>(");
  }

  // Claims set for the session (set_config(..., false) outside a
  // transaction): what every transaction starts with.
  let sessionClaims: string | null = null;
  const fresh = (inTransaction: boolean): State => ({
    inTransaction,
    role: null,
    claims: sessionClaims,
  });
  let state = fresh(false);
  const savepoints: { name: string; state: State }[] = [];
  let out = "";
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.kind === "meta") {
      out += p.text;
      continue;
    }
    const code = p.code.replace(/\s+/g, " ").trim().toLowerCase();
    const isCall = CALL.test(p.code);
    let m: RegExpExecArray | null;
    if (/^(begin|start transaction)\b/.test(code)) {
      state = fresh(true);
      savepoints.length = 0;
    } else if ((m = /^rollback(?: work| transaction)? to(?: savepoint)? ("?[\w]+"?)/.exec(code))) {
      const at = savepoints.map((s) => s.name).lastIndexOf(m[1]);
      if (at === -1) unsure(`it rolls back to a savepoint it never made (${m[1]})`);
      state = { ...savepoints[at].state };
      savepoints.length = at + 1;
    } else if (/^(commit|end|abort|rollback)\b/.test(code)) {
      state = fresh(false);
      savepoints.length = 0;
    } else if ((m = /^savepoint ("?[\w]+"?)/.exec(code))) {
      savepoints.push({ name: m[1], state: { ...state } });
    } else if ((m = /^release(?: savepoint)? ("?[\w]+"?)/.exec(code))) {
      const at = savepoints.map((s) => s.name).lastIndexOf(m[1]);
      if (at !== -1) savepoints.length = at;
    } else if ((m = /^set local role ("[^"]+"|\w+)/.exec(code))) {
      if (isCall) unsure("one statement both sets the role and calls");
      if (!state.inTransaction)
        unsure("it uses set local outside a transaction (where it does nothing)");
      state.role = m[1] === "none" ? null : m[1].replaceAll('"', "");
    } else if (/^reset role\b/.test(code)) {
      state.role = null;
    } else if (/^set (session )?role\b/.test(code) || /^set (session )?session authorization\b/.test(code)) {
      unsure("it sets a session-level role");
    }
    const claims = claimsSet(p);
    if (claims !== undefined) {
      if (isCall) unsure("one statement both sets the claims and calls");
      if (claims === UNKNOWN) unsure("it sets request.jwt.claims in a way not read here (not set_config() with a literal)");
      const { value, local } = claims as { value: string; local: boolean };
      if (local && !state.inTransaction)
        unsure("it uses set local outside a transaction (where it does nothing)");
      if (!local && state.inTransaction)
        unsure("it sets request.jwt.claims for the session inside a transaction");
      if (!local) sessionClaims = value;
      state.claims = value;
    }
    if (!isCall) {
      out += p.text;
      continue;
    }
    // The call: as whom?
    if (state.claims === UNKNOWN) unsure("its claims could not be read");
    const claimsText = state.claims as string | null;
    let parsed: Record<string, unknown> | null = null;
    if (claimsText !== null) {
      try {
        parsed = JSON.parse(claimsText) as Record<string, unknown>;
      } catch {
        unsure("its claims are not JSON");
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        unsure("its claims are not a JSON object");
    }
    const role = state.role;
    const member =
      role === "authenticated" || (role === null && parsed?.role === "authenticated");
    if (!member) {
      if (role !== null && !["service_role", "anon", "platform_server", "postgres"].includes(role))
        unsure(`it calls as a role not known here (${role})`);
      out += p.text;
      continue;
    }
    if (claimsText === null || parsed === null)
      unsure("it calls as authenticated with no claims");
    const server = JSON.stringify({ ...parsed, role: "platform_server" });
    const lead = /^\s*/.exec(p.text)![0];
    // A call ended by \g, \gx or \gset (not ";"): that meta-command is what
    // sends it, so it goes straight after the call, before the lines that
    // put the role and claims back (else they would join the call's query).
    const sender = pieces[i + 1];
    let call = p.text.slice(lead.length);
    if (sender?.kind === "meta" && /^\\(g|gx|gset)(\s|$)/.test(sender.code)) {
      call = `${call.trimEnd()}\n${sender.code}`;
      i++;
    }
    if (!state.inTransaction) {
      // A member's call on its own, with the claims set for the session (the
      // race files): it runs in a transaction of its own, as it would have
      // (one statement is one transaction), with the server's role and claims
      // set local to it, so both are gone when it ends, committed or not.
      out +=
        `${lead}\n\\o /dev/null\nbegin;\nset local request.jwt.claims = ${sqlText(server)};\nset local role platform_server;\n\\o\n` +
        call +
        `\n\\o /dev/null\ncommit;\n\\o\n`;
      continue;
    }
    out +=
      `${lead}\n\\o /dev/null\nset local request.jwt.claims = ${sqlText(server)};\nset local role platform_server;\n\\o\n` +
      call +
      `\n\\o /dev/null\nset local role ${role ?? "none"};\nset local request.jwt.claims = ${sqlText(claimsText!)};\n\\o\n`;
  }
  return out;
}
