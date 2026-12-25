/**
 * The rental agreement's PDF on the real database (part C1): what
 * agreement_view() and agreement_offer() answer is what the drawing takes; a
 * signed one is the same bytes whatever changes afterwards; and only owner,
 * manager and staff of that very shop get it. And the cleaning after 24
 * months, which only says what it would do (migration 20270101003720).
 * Shops, people and texts are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agreementPdf,
  agreementToSignPdf,
  type AgreementPdfAnswer,
} from "@/lib/agreement/pdf";
import { pdfWords } from "@/lib/agreement/words/pdf-v2";
import { letters, paperText, readPdf } from "../papers/read-pdf";
import { full, save } from "./agreement-terms";
import {
  deleteCustomer,
  giveBackDeposit,
  pickedUp,
  returned,
  takeDeposit,
} from "./customer-delete";
import { type Fields, mergeInto, person } from "./customer-merge";
import {
  anonClient,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type Db,
  type TestTenant,
} from "./helpers";
import { answer, between, cancel, runOut } from "./order-status";
import {
  booked,
  run,
  shopWithTerms,
  signNow,
  stored,
  th,
} from "./signed-agreements";
import { must } from "./staff-charges";

let shop: TestTenant;
let other: TestTenant;
beforeAll(async () => {
  [shop, other] = await Promise.all([
    shopWithTerms("agreement-pdf"),
    shopWithTerms("agreement-pdf-2"),
  ]);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 120_000);

const DAY = 24 * 60;
const plain = { compress: false };
const db = (of: Db) => of as unknown as Parameters<typeof agreementPdf>[0];
const show = (of: Db, orderId: string, id: string, tenant = shop.id) =>
  agreementPdf(db(of), tenant, orderId, id, plain);
const toSign = (
  of: Db,
  orderId: string,
  language?: "en" | "th",
  tenant = shop.id,
) => agreementToSignPdf(db(of), tenant, orderId, language, plain);
function bytes(got: AgreementPdfAnswer): Uint8Array {
  if (got.kind !== "ready") throw new Error(JSON.stringify(got));
  return got.pdf;
}
const textOf = (got: AgreementPdfAnswer) =>
  letters(paperText(readPdf(bytes(got))));
const staff = () => shop.members.staff.db;

describe("a signed one", () => {
  it("is the same bytes after every name, price, setting and term has changed, and says what was signed", async () => {
    const o = await booked(shop);
    const { id } = await signNow(shop, o.orderId);
    const before = bytes(await show(staff(), o.orderId, id));
    const text = letters(paperText(readPdf(before)));
    for (const part of [
      "Anna Berg",
      "Sweden",
      "3,000.00 THB",
      ...full.ticks,
      full.question!.no,
    ])
      expect(text, part).toContain(letters(part));
    const at = (
      table: string,
      set: string,
      where = `tenant_id = '${shop.id}'`,
    ) => {
      const rows = Number(
        run(
          `with u as (update platform.${table} set ${set} where ${where} returning 1) select count(*) from u;`,
        ),
      );
      expect(rows, `${table}: ${set}`).toBeGreaterThan(0);
    };
    at("products", "name = 'CHANGED bike'", `id = '${o.products[0]}'`);
    at("tenants", "name = 'CHANGED shop'", `id = '${shop.id}'`);
    at("locations", "name = 'CHANGED place', timezone = 'Asia/Tokyo'");
    at(
      "customers",
      "full_name = 'CHANGED person', phone = '+66899999999', email = 'changed@example.test', local_address = 'CHANGED'",
      `id = '${o.customer}'`,
    );
    at(
      "rentals",
      "ends_at = ends_at + interval '2 days'",
      `order_id = '${o.orderId}'`,
    );
    run(`insert into platform.document_settings (tenant_id, legal_name, address) values ('${shop.id}', 'CHANGED Co., Ltd.', 'CHANGED road')
      on conflict (tenant_id) do update set legal_name = excluded.legal_name, address = excluded.address;`);
    // The staff's own names are on no paper: they are read as they are today.
    run(
      `update public.profiles set name = 'CHANGED staff' where id = '${shop.members.staff.id}';`,
    );
    must(
      await answer(
        rpcAnswer(shop.members.owner.db, "mark_agreement_checked", {
          p_tenant_id: shop.id,
          p_agreement_id: id,
        }),
      ),
    );
    const saved = await save(shop.members.owner.db, shop.id, 1, {
      en: {
        ...full,
        terms: "# CHANGED terms",
        ticks: ["CHANGED", "CHANGED too"],
        notice: "CHANGED",
      },
      th,
    });
    expect(saved).toMatchObject({ ok: true, version: 2 });
    const after = bytes(await show(staff(), o.orderId, id));
    expect(Buffer.from(after).equals(before)).toBe(true);
    // Today's paper to sign says today's words: the changes are real.
    expect(textOf(await toSign(staff(), o.orderId, "en"))).toContain(
      "CHANGEDterms",
    );
  });
  it("after Delete customer it says so, and keeps the name and the figures", async () => {
    const customer = await person(shop);
    const o = await booked(shop, { customer, charge: 0 });
    const { id } = await signNow(shop, o.orderId);
    must(await answer(cancel(staff(), shop, o.orderId)));
    await deleteCustomer(shop, customer);
    const text = textOf(await show(staff(), o.orderId, id));
    expect(text).toContain(
      letters("The signature, phone, email and address were erased on"),
    );
    expect(text).toContain("AnnaBerg");
    for (const gone of ["+66812345678", "anna@example.test", "BeachHotel"])
      expect(text).not.toContain(gone);
  });
  it("owner, manager and staff of that shop, its order, and nobody else", async () => {
    const [o, second] = [await booked(shop), await booked(shop)];
    const { id } = await signNow(shop, o.orderId);
    for (const role of ["owner", "manager", "staff"] as const) {
      expect(
        (await show(shop.members[role].db, o.orderId, id)).kind,
        role,
      ).toBe("ready");
      expect((await toSign(shop.members[role].db, o.orderId)).kind, role).toBe(
        "ready",
      );
    }
    const none = { kind: "not_found" };
    for (const role of ["mechanic", "driver"] as const) {
      expect(await show(shop.members[role].db, o.orderId, id), role).toEqual(
        none,
      );
      expect(await toSign(shop.members[role].db, o.orderId), role).toEqual(
        none,
      );
    }
    const stranger = other.members.owner.db;
    // By this shop's address, and by their own with this shop's ids.
    for (const tenant of [shop.id, other.id]) {
      expect(await show(stranger, o.orderId, id, tenant)).toEqual(none);
      expect(await toSign(stranger, o.orderId, "en", tenant)).toEqual(none);
    }
    expect(await show(staff(), second.orderId, id)).toEqual(none);
    expect((await show(anonClient(), o.orderId, id)).kind).toBe("failed");
  });
});

describe("to sign by hand", () => {
  it("is drawn in both languages, holds nothing of the customer, and leaves nothing behind", async () => {
    const o = await booked(shop);
    for (const language of ["en", "th"] as const) {
      const text = textOf(await toSign(staff(), o.orderId, language));
      expect(text).toContain(letters(pdfWords[language].notSigned));
      for (const theirs of ["AnnaBerg", "+66812345678", "anna@example.test"])
        expect(text).not.toContain(theirs);
    }
    expect(
      sqlValue(
        `select count(*) from platform.agreements where order_id = '${o.orderId}';`,
      ),
    ).toBe("0");
  });
  it("a canceled order, one without a customer and a shop without terms: none, with the reason", async () => {
    const o = await booked(shop, { charge: 0 });
    must(await answer(cancel(staff(), shop, o.orderId)));
    expect(await toSign(staff(), o.orderId)).toEqual({
      kind: "refused",
      reason: "order_canceled",
    });
    const { start: from, end: to } = between(DAY, 2 * DAY);
    const held = await booked(shop, {
      action: "hold",
      rentals: [{ from, to }],
    });
    expect((await toSign(staff(), held.orderId)).kind).toBe("ready");
    runOut(held.orderId);
    expect(await toSign(staff(), held.orderId)).toEqual({
      kind: "refused",
      reason: "hold_expired",
    });
    const empty = await booked(shop, { customer: null, action: "draft" });
    expect(await toSign(staff(), empty.orderId)).toEqual({
      kind: "refused",
      reason: "no_customer",
    });
  });
});

function rpcAnswer(of: Db, fn: string, args: Fields) {
  return of.rpc(fn as never, args as never) as unknown as Parameters<
    typeof answer
  >[0];
}

describe("the cleaning after 24 months only says what it would do", () => {
  type Row = {
    agreement_id: string;
    over_at: string;
    due_at: string;
    held_by: string | null;
    erases: string[];
    keeps: string[];
  };
  const at = (moment: string, ids: string[]) =>
    JSON.parse(
      sqlValue(`select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb)
        from platform_private.agreements_to_clean(${moment}) c
        where c.agreement_id = any ('{${ids.join(",")}}'::uuid[]);`),
    ) as Row[];
  const LATER = "now() + interval '30 months'";
  const PERSONAL = ["phone", "email", "address", "strokes", "random"];

  it("a returned rental: not a second before 24 months after its end, then all but the proof; and nothing changes", async () => {
    const out = await returned(shop, await person(shop));
    const { id } = await signNow(shop, out.orderId);
    const before = stored(id);
    const [row] = at(LATER, [id]);
    expect(row).toMatchObject({
      held_by: null,
      erases: ["content", "answer", "language", ...PERSONAL],
      keeps: [
        "content_hash",
        "personal_hash",
        "signed_at",
        "way",
        "name",
        "nationality",
        "version_id",
      ],
    });
    const last =
      sqlValue(`select to_jsonb(greatest(a.signed_at, max(r.ends_at), max(r.returned_at))) #>> '{}'
      from platform.agreements a join platform.rentals r on r.order_id = a.order_id where a.id = '${id}' group by a.id;`);
    expect(Date.parse(row!.over_at)).toBe(Date.parse(last));
    const due = `('${row!.over_at}'::timestamptz at time zone 'UTC' + interval '24 months') at time zone 'UTC'`;
    expect(at(due, [id])).toHaveLength(1);
    expect(at(`${due} - interval '1 millisecond'`, [id])).toEqual([]);
    expect(at("now()", [id])).toEqual([]);
    expect(stored(id)).toEqual(before);
  });
  it("still out, money open, or a deposit held: it waits, and says for what", async () => {
    const [out, owing, held] = [
      await pickedUp(shop, await person(shop)),
      await returned(shop, await person(shop), 5_000),
      await returned(shop, await person(shop)),
    ];
    const deposit = await takeDeposit(shop, held.orderId, 1_000);
    const ids: string[] = [];
    for (const o of [out, owing, held])
      ids.push((await signNow(shop, o.orderId)).id);
    const why = () => ids.map((id) => at(LATER, [id])[0]!.held_by);
    expect(why()).toEqual(["order_not_finished", "money_open", "deposit_held"]);
    await giveBackDeposit(shop, held.orderId, deposit, 1_000);
    expect(why()).toEqual(["order_not_finished", "money_open", null]);
  });
  it("a canceled order counts too; after Delete customer only what is left; a merged customer's as well", async () => {
    const [gone, kept, merged] = [
      await person(shop),
      await person(shop),
      await person(shop),
    ];
    const ids: string[] = [];
    for (const customer of [gone, merged]) {
      const o = await booked(shop, { customer, charge: 0 });
      ids.push((await signNow(shop, o.orderId)).id);
      must(await answer(cancel(staff(), shop, o.orderId)));
    }
    await deleteCustomer(shop, gone);
    await mergeInto(shop, kept, merged);
    expect(at(LATER, [ids[0]!])[0]).toMatchObject({
      held_by: null,
      erases: ["content", "answer", "language"],
    });
    expect(at(LATER, [ids[1]!])[0]).toMatchObject({
      held_by: null,
      erases: ["content", "answer", "language", ...PERSONAL],
    });
  });
  it("nobody may call it from outside, and no job, function or trigger does", async () => {
    for (const role of ["anon", "authenticated", "service_role"])
      expect(
        sql(
          `begin; set local role ${role}; select * from platform_private.agreements_to_clean(); rollback;`,
        ).failed,
        role,
      ).toContain("permission denied");
    for (const client of [serviceClient(), shop.members.owner.db])
      expect(
        (await client.rpc("agreements_to_clean" as never)).error,
      ).not.toBeNull();
    expect(
      sqlValue(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private') and p.proname <> 'agreements_to_clean' and p.prosrc like '%agreements_to_clean%';`),
    ).toBe("0");
    if (
      sqlValue(
        "select count(*) from pg_extension where extname = 'pg_cron';",
      ) === "1"
    )
      expect(
        sqlValue(
          "select count(*) from cron.job where command like '%agreements_to_clean%';",
        ),
      ).toBe("0");
  });
});
