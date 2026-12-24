/**
 * How long each text of Moto Mangos' tables may be (20270101003330): the limit
 * itself is taken, one character more is refused, in a table made like the
 * real one with its checks. And the migration stops, with the column's name
 * and nothing of the row, where a longer text is there already.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { psql } from "./psql";

const LIMITS: [table: string, column: string, limit: number][] = [
  ["shops", "name", 120],
  ["shops", "about", 4000],
  ["shops", "maps_url", 500],
  ["shops", "nearest_station", 200],
  ["shops", "review_notes", 4000],
  ["profiles", "name", 500],
  ["profiles", "email", 320],
  ["profiles", "whatsapp", 40],
  ["profiles", "line_user_id", 100],
  ["shop_contacts", "whatsapp", 100],
  ["shop_contacts", "line_id", 100],
  ["shop_closures", "note", 1000],
  ["reviews", "text", 4000],
  ["bookings", "cancel_reason", 1000],
  ["bookings", "delivery_address", 1000],
  ["bike_catalog", "review_notes", 4000],
];

/** Writes a Thai text of `length` characters, and nothing else, to the column. */
const write = (table: string, column: string, length: number) =>
  psql(`begin;
    create temp table probe (like public.${table} including constraints);
    do $$ declare c text; begin
      for c in select attname from pg_attribute
        where attrelid = 'probe'::regclass and attnum > 0 and attnotnull
      loop execute format('alter table probe alter %I drop not null', c); end loop;
    end $$;
    insert into probe (${column}) values (repeat('ก', ${length}));
    rollback;`);

describe("the length of a text", () => {
  it.each(LIMITS)("%s.%s: %i characters, and no more", async (table, column, limit) => {
    expect((await write(table, column, limit)).failed).toBe("");
    expect((await write(table, column, limit + 1)).failed).toContain(
      `${table}_${column}_length`,
    );
  });

  it("the migration stops where a longer one is there, and names the column only", async () => {
    const file = readFileSync(
      new URL(
        "../../../../supabase/migrations/20270101003330_marketplace_admin_record.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const block = /do \$sizes\$[\s\S]*?\$sizes\$;/.exec(file)![0];
    const run = (shop: string) =>
      psql(`begin; alter table public.shops drop constraint shops_name_length;
        ${shop}
        ${block}
        rollback;`);
    // It adds the limits too, so those that are there go first.
    const drop = LIMITS.filter(([, column, limit]) => !(column === "name" && limit === 120))
      .map(([t, c]) => `alter table public.${t} drop constraint ${t}_${c}_length;`)
      .join("\n");
    expect((await run(drop)).failed).toBe("");
    const { failed } = await run(
      `${drop} update public.shops set name = 'Secret' || repeat('x', 200) where id = (select id from public.shops limit 1);`,
    );
    expect(failed).toContain("shops.name: 1");
    expect(failed).not.toContain("Secret");
  });
});
