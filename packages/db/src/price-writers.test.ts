/**
 * The one list of the 14 price-writing functions (neon-move-plan.md §8a
 * point 7; row 5.3): the app's factory, the tests and the Neon-only grant
 * file name the same 14. The grant file is read as text: its revoke from
 * `authenticated`, its grant to `platform_server` and its end check's
 * array must each name exactly the list, no more, no fewer.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPriceWriter, PRICE_WRITERS } from "./price-writers";

const GRANTS = new URL(
  "../../../supabase/neon-only/20261220000100_platform_server_grants.sql",
  import.meta.url,
);
/** The extra charges' own grant file (20270101002950): the last two of the list. */
const STAFF_CHARGE_GRANTS = new URL(
  "../../../supabase/neon-only/20270101002960_platform_staff_charge_grants.sql",
  import.meta.url,
);
const STAFF_CHARGE_WRITERS = ["add_staff_charge", "add_unit_charge"];
/** The pencil on a saved line (20270101003790): its own grant file. */
const SAVED_PRICE_GRANTS = new URL(
  "../../../supabase/neon-only/20270101003795_platform_saved_price_grants.sql",
  import.meta.url,
);
const SAVED_PRICE_WRITERS = ["change_line_price"];
/** The 14 of the first grant file. */
const FIRST = PRICE_WRITERS.filter(
  (f) => ![...STAFF_CHARGE_WRITERS, ...SAVED_PRICE_WRITERS].includes(f),
);

/** The function names in a `<verb> execute on function ... <to|from> <role>;` statement. */
function namesIn(sql: string, statement: RegExp): string[] {
  const m = statement.exec(sql);
  if (!m) throw new Error(`not found in the grant file: ${statement}`);
  return [...m[1].matchAll(/platform\.([a-z_]+)\(/g)].map((x) => x[1]);
}

describe("PRICE_WRITERS", () => {
  const sql = readFileSync(GRANTS, "utf8");

  it("holds 17 names, each once", () => {
    expect(PRICE_WRITERS).toHaveLength(17);
    expect(new Set(PRICE_WRITERS).size).toBe(17);
  });

  it("equals the Neon-only grant file's revoke from authenticated", () => {
    const names = namesIn(
      sql,
      /revoke execute on function([\s\S]*?)from authenticated;/,
    );
    expect([...names].sort()).toEqual([...FIRST].sort());
  });

  it("equals its grant to platform_server", () => {
    const names = namesIn(
      sql,
      /grant execute on function([\s\S]*?)to platform_server;/,
    );
    expect([...names].sort()).toEqual([...FIRST].sort());
  });

  it("equals its end check's list", () => {
    const m = /v_names text\[\] := array\[([\s\S]*?)\];/.exec(sql);
    if (!m) throw new Error("the end check's array is not found");
    const names = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect([...names].sort()).toEqual([...FIRST].sort());
  });

  it("the extra charges' grant file: revokes and grants the other two, once each, and its end check names those of its day", () => {
    const two = readFileSync(STAFF_CHARGE_GRANTS, "utf8");
    for (const statement of [
      /revoke execute on function([\s\S]*?)from authenticated;/,
      /grant execute on function([\s\S]*?)to platform_server;/,
    ])
      expect(namesIn(two, statement).sort()).toEqual(STAFF_CHARGE_WRITERS);
    expect(two.match(/execute on function/g)).toHaveLength(2);
    const m = /v_names text\[\] := array\[([\s\S]*?)\];/.exec(two);
    if (!m) throw new Error("the end check's array is not found");
    const names = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect([...names].sort()).toEqual([...FIRST, ...STAFF_CHARGE_WRITERS].sort());
  });

  it("the saved line's grant file: revokes and grants the one, and its end check names all 17", () => {
    const one = readFileSync(SAVED_PRICE_GRANTS, "utf8");
    for (const statement of [
      /revoke execute on function([\s\S]*?)from authenticated;/,
      /grant execute on function([\s\S]*?)to platform_server;/,
    ])
      expect(namesIn(one, statement)).toEqual(SAVED_PRICE_WRITERS);
    expect(one.match(/execute on function/g)).toHaveLength(2);
    const m = /v_names text\[\] := array\[([\s\S]*?)\];/.exec(one);
    if (!m) throw new Error("the end check's array is not found");
    const names = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect([...names].sort()).toEqual([...PRICE_WRITERS].sort());
  });

  it("the file has one revoke and one grant of functions, so none is missed", () => {
    expect(sql.match(/execute on function/g)).toHaveLength(2);
  });

  it("isPriceWriter() answers by the list alone", () => {
    for (const fn of PRICE_WRITERS) expect(isPriceWriter(fn)).toBe(true);
    for (const fn of [
      "confirm_order",
      "record_payment",
      "save_customer",
      "pick_up",
      "CREATE_ORDER",
      "create_order ",
      "",
      "toString",
      "__proto__",
    ])
      expect(isPriceWriter(fn), fn).toBe(false);
  });
});
