/**
 * "Delete customer" on one customer who has everything the parts brought
 * together: details, a passport number and a photo (file storage,
 * 20270101003620), a buyer's name and tax ID with a deposit's slips (papers
 * 1.3, 20270101003650) and a signed agreement (20270101003720). Each part has
 * tests of its own; here a part that is lost in a join is missed. The person
 * and the company are made up; words with MARK stand for what must go.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { lockPassportNumber } from "@/lib/files/passport-number";
import { deleteCustomer, giveBackDeposit, takeDeposit } from "./customer-delete";
import { person } from "./customer-merge";
import { account, answerOf, call, connect, insertFile, withFilesSecret } from "./files";
import { fileRow } from "./files-app";
import { deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { answer, cancel } from "./order-status";
import { buyerRow, COMPANY, paperOf, saveBuyer, switchOn } from "./papers";
import { booked, shopWithTerms, signNow, stored, STROKES } from "./signed-agreements";
import { must } from "./staff-charges";

withFilesSecret();

let shop: TestTenant;
beforeAll(async () => {
  shop = await shopWithTerms("delete-together");
  await switchOn(shop);
  await connect(shop, account(shop.slug));
}, 120_000);
afterAll(() => deleteTenant(shop), 120_000);

const RECORD = {
  phone: "+66 MARKphone", email: "markrecord@example.test", local_address: "MARKroom", notes: "MARKnote",
};
const TYPED = {
  name: "Anna Example", nationality: "SE", phone: "MARKtyped", email: "marktyped@example.test", address: "MARKhotel",
};

/** Every table with the shop's rows, by what the database says it has. */
const tables = () =>
  sqlValue(`
    select c.table_schema || '.' || c.table_name from information_schema.columns c
    join information_schema.tables b using (table_schema, table_name)
    where c.table_schema in ('platform', 'platform_private') and c.column_name = 'tenant_id'
      and b.table_type = 'BASE TABLE' order by 1;`).split("\n");
/** Which of the texts stand in any row of the shop's, in any column. */
const found = (needles: string[]) => {
  const rows = tables().map((t) => `select x::text as line from ${t} x where x.tenant_id = '${shop.id}'`);
  const out = sqlValue(`
    with needle as (select e.value as text from jsonb_array_elements_text($n$${JSON.stringify(needles)}$n$::jsonb) e)
    select n.text from needle n
    where exists (select 1 from (${rows.join(" union all ")}) r where strpos(r.line, n.text) > 0);`);
  return out ? out.split("\n").sort() : [];
};

it("a signed agreement, a photo, a passport number and a buyer's name: each is there, and each is gone after one delete", async () => {
  const anna = await person(shop, { full_name: TYPED.name, nationality: "SE" });
  const number = lockPassportNumber([{ id: "k1", key: randomBytes(32) }], shop.id, "ZZ1234567");
  if (!number.ok) throw new Error(number.reason);
  const saved = answerOf(await call(shop.members.owner.db, "save_customer", {
    p_tenant_id: shop.id,
    p_customer: {
      id: anna, full_name: TYPED.name, ...RECORD, passport_number: number.stored,
      expected_updated_at: sqlValue(`select to_jsonb(c) ->> 'updated_at' from platform.customers c where id = '${anna}';`),
    },
  }));
  expect(saved).toMatchObject({ ok: true });
  const photo = insertFile(shop, { state: "ready", recordId: anna });

  const { orderId } = await booked(shop, { customer: anna, charge: 0 });
  const buyer = await saveBuyer(shop.members.staff.db, shop, orderId, COMPANY);
  expect(buyer).toMatchObject({ error: null, data: { ok: true } });
  const { id: agreement } = await signNow(shop, orderId, { details: TYPED });
  const deposit = await takeDeposit(shop, orderId, 300_000);
  await giveBackDeposit(shop, orderId, deposit, 300_000);
  must(await answer(cancel(shop.members.staff.db, shop, orderId)));

  // Before: each one is there, so that "gone" below says something.
  const needles = [...Object.values(RECORD), TYPED.phone, TYPED.email, TYPED.address, number.stored, COMPANY.tax_id!, COMPANY.address!];
  expect(found(needles)).toEqual([...needles].sort());
  expect(fileRow(photo).state).toBe("ready");
  expect(buyerRow(orderId)).toContain(COMPANY.name);
  const slip = await paperOf(deposit);
  expect(slip.content.buyer).toMatchObject({ address: COMPANY.address, tax_id: COMPANY.tax_id });
  const signed = stored(agreement);
  expect(signed).toMatchObject({ ...TYPED, strokes: STROKES, erased_at: null });

  expect(await deleteCustomer(shop, anna)).toMatchObject({ ok: true });

  // The signed agreement: the signature and the details; the rest stays.
  const { erased_at, ...left } = stored(agreement);
  expect(erased_at).not.toBeNull();
  expect({ ...left, erased_at: null }).toEqual({
    ...signed, phone: null, email: null, address: null, strokes: null, random: null,
  });
  // The photo: marked, for the server to take out of the shop's Drive.
  expect(fileRow(photo)).toMatchObject({ state: "to_delete", delete_reason: "customer_deleted" });
  // The passport number.
  expect(sqlValue(`select passport_number is null and anonymised_at is not null from platform.customers where id = '${anna}';`)).toBe("t");
  // The buyer: the saved details, and the address and tax ID on the slip.
  expect(buyerRow(orderId)).toBe("");
  expect((await paperOf(deposit)).content.buyer).toMatchObject({ address: null, tax_id: null });
  // And nowhere else in the shop either, its history included.
  expect(found(needles)).toEqual([]);
});
