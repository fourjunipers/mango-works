// The shop of the papers' browser tests (papers.spec.ts): the sales tests'
// shop and people, with money that goes through the ledger's own functions,
// so that every payment gets its paper as it does at a counter.
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { thb } from "./cash-shop";
import { SalesShop } from "./sales-shop";

export const SELLER = {
  legal_name: "บริษัท เดโม สกู๊ตเตอร์ จำกัด",
  address: "99 ถนนตัวอย่าง ต.ป่าตอง อ.กะทู้ ภูเก็ต 83150",
  tax_id: "0835558000001",
  branch: "head_office",
};

/** Opens the one door for this shop: closed for every real one. */
export const openSwitch = (shop: SalesShop) =>
  shop.run(
    "insert into platform_private.papers_switch_open (tenant_id) values ($1) on conflict do nothing",
    [shop.id],
  );

/** Papers on, as its owner. */
export async function papersOn(shop: SalesShop) {
  await openSwitch(shop);
  const answer = await call(shop, "save_document_settings", { ...SELLER, vat_registered: true, switch_on: true }, "owner");
  if (!answer.ok) throw new Error(JSON.stringify(answer));
}

type Answer = { ok: boolean; payment_id?: string; reason?: string };

/** One of the database's functions, as the shop's server or its owner. */
async function call(shop: SalesShop, fn: string, asked: object, as: "server" | "owner" = "server"): Promise<Answer> {
  return withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(
        as === "server"
          ? { role: "service_role" }
          : { role: "authenticated", sub: shop.cash.people.owner.id },
      ),
    ]);
    const { rows } = await c.query<{ a: Answer }>(`select platform.${fn}($1, $2::jsonb) as a`, [
      shop.id,
      JSON.stringify(asked),
    ]);
    await c.query("commit");
    return rows[0]!.a;
  });
}

const paid = (answer: Answer) => {
  if (!answer.ok || !answer.payment_id) throw new Error(JSON.stringify(answer));
  return answer.payment_id;
};

/** Something to pay, with 7% VAT in it, or with no VAT at all. */
export async function charge(shop: SalesShop, order: string, baht: number, kind = "booking", vat = true) {
  await shop.run(
    `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit, rate_groups, snapshot)
     values ($1, $2, $3, 'THB', now(), now(), $4, 0, 0, $5::jsonb, '{}'::jsonb)`,
    [shop.id, order, kind, thb(baht), JSON.stringify(vat ? [{ rate_bp: 700, gross: String(thb(baht)) }] : [])],
  );
}
export const pay = async (shop: SalesShop, order: string, baht: number, method = "cash") =>
  paid(await call(shop, "record_payment", { order_id: order, amount: thb(baht), method, source: "system", received_at: new Date().toISOString() }));
export const refund = async (shop: SalesShop, order: string, baht: number) =>
  paid(await call(shop, "record_refund", { order_id: order, amount: thb(baht), method: "cash", source: "system", received_at: new Date().toISOString() }));
export const deposit = async (shop: SalesShop, order: string, baht: number, kind = "deposit_in") =>
  paid(await call(shop, "record_deposit", { order_id: order, kind, amount: thb(baht), method: "cash", source: "system", received_at: new Date().toISOString() }));

/** Who the order's papers are made out to; a Russian name can't be printed. */
export const buyer = (shop: SalesShop, order: string, name: string) =>
  shop.run(
    `insert into platform.order_buyers (tenant_id, order_id, name) values ($1, $2, $3)
     on conflict (tenant_id, order_id) do update set name = excluded.name`,
    [shop.id, order, name],
  );
