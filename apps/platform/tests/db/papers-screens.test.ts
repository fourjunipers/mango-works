/**
 * The papers' screens against the database (documents-and-emails.md part
 * 2.1): what the Papers page, its CSV, the order page, "Make paper",
 * Settings › Papers and the customer's delete page read and send, through
 * the very functions the screens use (lib/papers-data.ts, papers-csv.ts,
 * papers-settings.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportPapers, papersCsv } from "../../lib/papers-csv";
import {
  makePaper,
  missingTaxPapers,
  orderPapers,
  papersPage,
} from "../../lib/papers-data";
import { canPapers } from "../../lib/papers-permissions";
import { readPaperSettings, savePaperSettings, switchPapersOn } from "../../lib/papers-settings";
import { roles } from "../../lib/roles";
import { exportSales } from "../../lib/sales-csv";
import { createCustomer, createTenant, deleteTenant, serviceClient, sqlValue, type Db, type TestTenant } from "./helpers";
import { addCharge, ledger, makeOrder, serverPays, taken } from "./ledger";
import { BANGKOK, openSwitch, SELLER, shopPapers, switchOn } from "./papers";

let shop: TestTenant;
let other: TestTenant;
let fresh: TestTenant;
let anna: string;
let order: string;
let paid: string;
let refunded: string;
let late: string;

const as = (t: TestTenant, role: keyof TestTenant["members"]): Db => t.members[role].db;
const name = (order: string, value: string | null) =>
  sqlValue(
    value === null
      ? `delete from platform.order_buyers where order_id = '${order}';`
      : `insert into platform.order_buyers (tenant_id, order_id, name)
         select tenant_id, id, '${value}' from platform.orders where id = '${order}';`,
  );
const orderFor = async (t: TestTenant, customer: string) => {
  const id = await makeOrder(t);
  sqlValue(`update platform.orders set customer_id = '${customer}' where id = '${id}';`);
  return id;
};
const ready = <T,>(read: { kind: "ready"; data: T } | { kind: string }): T => {
  if (!("data" in read)) throw new Error(read.kind);
  return read.data;
};

beforeAll(async () => {
  shop = await createTenant("papers-screens", BANGKOK);
  other = await createTenant("papers-screens-2", BANGKOK);
  fresh = await createTenant("papers-screens-3", BANGKOK);
  await switchOn(shop);
  await switchOn(other);
  anna = await createCustomer(shop.id, "Anna Smith");
  order = await orderFor(shop, anna);
  await addCharge(shop, order, { total: 150_000, groups: [[700, 150_000]] });
  paid = (await serverPays(shop, order, 150_000)).payment_id;
  taken(
    await ledger(serviceClient(), "record_deposit", shop, {
      order_id: order, kind: "deposit_in", amount: 300_000, method: "cash",
      source: "system", received_at: "2035-02-01T03:00:00Z",
    }),
  );
  await addCharge(shop, order, { kind: "difference", total: -50_000, groups: [[700, -50_000]] });
  refunded = taken(
    await ledger(serviceClient(), "record_refund", shop, {
      order_id: order, amount: 50_000, method: "cash", source: "system",
      received_at: "2035-02-02T03:00:00Z",
    }),
  ).payment_id;
  // A name the papers' font can't print: the payment stays, its paper is missing.
  const second = await orderFor(shop, anna);
  name(second, "Иван");
  await addCharge(shop, second, { total: 107_000, groups: [[700, 107_000]] });
  late = (await serverPays(shop, second, 107_000)).payment_id;
}, 180_000);
afterAll(async () => {
  for (const t of [shop, other, fresh]) await deleteTenant(t);
});

describe("who may (lib/papers-permissions.ts)", () => {
  it("says of every role what platform_private.paper_roles() says", () => {
    for (const action of ["read", "list", "settings"] as const)
      expect(roles.filter((r) => canPapers(r, action)), action).toEqual(
        roles.filter(
          (r) => sqlValue(`select '${r}' = any (platform_private.paper_roles('${action}')::text[]);`) === "t",
        ),
      );
  });
});

describe("the Papers page", () => {
  it("lists what the shop's papers are, newest first, with the order's own number, and the missing one", async () => {
    const page = ready(await papersPage(as(shop, "manager"), shop.id, {}));
    const made = (await shopPapers(shop)).reverse();
    expect(page.on).toBe(true);
    expect(page.papers.map((p) => p.id).sort()).toEqual(made.map((p) => p.id).sort());
    for (const p of page.papers) {
      const row = made.find((m) => m.id === p.id)!;
      expect([p.code, p.date, p.kind, p.total]).toEqual([row.code, row.doc_date, row.kind, row.total]);
      expect(p.buyer).toBe("Anna Smith");
      expect(String(p.orderNumber)).toBe(
        sqlValue(`select number from platform.orders where id = '${p.orderId}';`),
      );
    }
    expect(page.missing.map((m) => [m.paymentId, m.kind, m.amount])).toEqual([[late, "TI", 107_000]]);
  });

  it("filters by kind and date, and goes on with older ones", async () => {
    const db = as(shop, "owner");
    const only = ready(await papersPage(db, shop.id, { kind: "CN" }));
    expect(only.papers.map((p) => p.kind)).toEqual(["CN"]);
    expect(ready(await papersPage(db, shop.id, { from: "2035-02-02", to: "2035-02-02" })).papers).toHaveLength(1);
    const first = ready(await papersPage(db, shop.id, {}, 2));
    const rest = ready(await papersPage(db, shop.id, { before: first.next }, 2));
    expect(first.papers.length + rest.papers.length).toBe(3);
    expect(new Set([...first.papers, ...rest.papers].map((p) => p.id)).size).toBe(3);
    expect(rest.next).toBeNull();
  });

  it("staff, mechanics and another shop's owner are not allowed", async () => {
    for (const db of [as(shop, "staff"), as(shop, "mechanic"), as(other, "owner")])
      expect(await papersPage(db, shop.id, {})).toEqual({ kind: "not_allowed" });
  });

  it("the CSV holds every paper of the filter once, read page by page", async () => {
    const file = await exportPapers(as(shop, "manager"), shop.id, {}, 2);
    expect(ready(file).map((p) => p.code).sort()).toEqual((await shopPapers(shop)).map((p) => p.code).sort());
    expect(await exportPapers(as(shop, "staff"), shop.id, {})).toEqual({ kind: "not_allowed" });
  });
});

describe("the bookkeeper's file against the Sales page's", () => {
  it("a deposit kept in part, twice, whole, and given back: the month's sums agree in sales, VAT and deposits; a canceled paper counts nowhere", async () => {
    const t = await createTenant("papers-screens-6", BANGKOK);
    try {
      await switchOn(t);
      const db = as(t, "owner");
      const move = async (order_id: string, kind: string, amount: number, day: number, source?: string) =>
        taken(
          await ledger(serviceClient(), "record_deposit", t, {
            order_id, kind, amount, source: "system", received_at: `2035-02-0${day}T03:00:00Z`,
            ...(kind === "deposit_capture" ? {} : { method: "cash" }),
            ...(source ? { deposit_source_id: source } : {}),
          }),
        ).payment_id;
      const owing = async (total: number) => {
        const id = await makeOrder(t);
        await addCharge(t, id, { kind: "late_return", total, groups: [[700, total]] });
        return id;
      };
      const read = async () => {
        const file = ready(await exportPapers(db, t.id, { from: "2035-02-01", to: "2035-02-28" }, 3));
        const lines = papersCsv(file, {
          columns: Array.from({ length: 12 }, (_, i) => `c${i}`),
          kind: (k) => k, walkIn: "w", issued: "i", canceled: "x",
        }).trim().split("\r\n").slice(1).map((l) => l.split(","));
        const sum = (i: number, order?: string) =>
          lines.filter((l) => !order || l[4] === order).reduce((n, l) => n + Math.round(Number(l[i]) * 100), 0);
        return { file, sum, sales: sum(5), vat: sum(7), deposits: sum(8) };
      };

      // 3,000 taken, 1,200 kept, 1,800 given back.
      const one = await owing(120_000);
      const d1 = await move(one, "deposit_in", 300_000, 1);
      const kept = await move(one, "deposit_capture", 120_000, 2, d1);
      await move(one, "deposit_out", 180_000, 2, d1);
      const first = await read();
      expect([first.sales, first.deposits]).toEqual([120_000, 0]);
      // Kept in two parts, 500 still held.
      const two = await owing(100_000);
      const d2 = await move(two, "deposit_in", 150_000, 3);
      await move(two, "deposit_capture", 40_000, 4, d2);
      await move(two, "deposit_capture", 60_000, 5, d2);
      // Everything kept, beside an ordinary payment.
      const three = await owing(250_000);
      const d3 = await move(three, "deposit_in", 200_000, 6);
      await move(three, "deposit_capture", 200_000, 7, d3);
      await serverPays(t, three, 50_000, { received_at: "2035-02-08T03:00:00Z" });

      const all = await read();
      expect(all.deposits).toBe(50_000);
      const sales = await exportSales(db as never, t.id, {
        from: "2035-02-01", to: "2035-02-28", compare_from: "2035-01-01", compare_to: "2035-01-31",
      });
      if (sales.kind !== "ready") throw new Error(sales.kind);
      const total = (column: "sales" | "vat" | "deposits") => sales.rows.reduce((n, r) => n + r[column], 0);
      expect(all).toMatchObject({ sales: total("sales"), vat: total("vat"), deposits: total("deposits") });

      sqlValue(`update platform.documents set status = 'canceled', canceled_at = now(), cancel_reason = 'A test'
        where payment_id = '${kept}';`);
      const after = await read();
      expect([after.sales, after.deposits]).toEqual([all.sales - 120_000, all.deposits + 120_000]);
    } finally {
      await deleteTenant(t);
    }
  }, 120_000);
});

describe("a refund for a look", () => {
  it("a helmet of 500 without VAT refunded on an invoice with VAT: listed with its order and its credit note, whose VAT is 32.71", async () => {
    const t = await createTenant("papers-screens-7", BANGKOK);
    try {
      await switchOn(t);
      const id = await makeOrder(t);
      await addCharge(t, id, { total: 150_000, groups: [[700, 150_000]] });
      await serverPays(t, id, 150_000);
      expect(ready(await papersPage(as(t, "manager"), t.id, {})).look).toEqual([]);
      await addCharge(t, id, { kind: "difference", total: -50_000 });
      const refund = taken(
        await ledger(serviceClient(), "record_refund", t, {
          order_id: id, amount: 50_000, method: "cash", source: "system", received_at: "2035-02-02T03:00:00Z",
        }),
      ).payment_id;
      const page = ready(await papersPage(as(t, "manager"), t.id, { kind: "DP" }));
      const note = (await shopPapers(t)).find((p) => p.payment_id === refund)!;
      expect(page.look).toMatchObject([
        { paymentId: refund, orderId: id, amount: 50_000, currency: "THB", paper: { id: note.id, code: note.code } },
      ]);
      const [listed] = ready(await papersPage(as(t, "manager"), t.id, { kind: "CN" })).papers;
      expect(listed).toMatchObject({ code: note.code, vat: 3_271 });
    } finally {
      await deleteTenant(t);
    }
  });
});

describe("the papers on an order", () => {
  it("each payment, refund and deposit has its paper's number; staff read it, mechanics and another shop don't", async () => {
    const papers = ready(await orderPapers(as(shop, "staff"), shop.id, order));
    const made = await shopPapers(shop);
    const of = (payment: string) => papers.find((p) => p.paymentId === payment);
    expect(of(paid)).toMatchObject({ state: "made", paper: { code: made.find((p) => p.payment_id === paid)!.code } });
    expect(of(refunded)?.paper?.code).toMatch(/^CN-/);
    expect(papers.find((p) => p.paymentKind === "deposit_in")?.paper?.code).toMatch(/^DP-/);
    expect(await orderPapers(as(shop, "mechanic"), shop.id, order)).toEqual({ kind: "not_allowed" });
    expect(await orderPapers(as(other, "owner"), other.id, order)).toEqual({ kind: "not_found" });
  });

  it("a payment from before the switch says so, and isn't missing", async () => {
    const early = await makeOrder(fresh);
    await addCharge(fresh, early, { total: 10_000 });
    const payment = (await serverPays(fresh, early, 10_000)).payment_id;
    expect(ready(await orderPapers(as(fresh, "staff"), fresh.id, early))).toEqual([]);
    openSwitch(fresh);
    await savePaperSettings(as(fresh, "owner"), fresh.id, form({}));
    const saved = ready(await readPaperSettings(as(fresh, "owner"), fresh.id));
    expect(await switchPapersOn(as(fresh, "owner"), fresh.id, saved.version)).toEqual({ ok: true });
    const [paper] = ready(await orderPapers(as(fresh, "staff"), fresh.id, early));
    expect(paper).toMatchObject({ paymentId: payment, state: "before_switch", paper: null });
  });
});

describe("Make paper", () => {
  it("staff are told why it can't be made, make it once the name is right, and a second press says it is there", async () => {
    const staff = as(shop, "staff");
    expect(await makePaper(staff, shop.id, late)).toEqual({ ok: false, reason: "name_unprintable" });
    const its = sqlValue(`select order_id from platform.payments where id = '${late}';`);
    name(its, null);
    const made = await makePaper(staff, shop.id, late);
    expect(made).toMatchObject({ ok: true, papers: [{ paymentId: late }] });
    if (made.ok) expect(made.papers[0]!.code).toMatch(/^TI-2035-/);
    expect(await makePaper(staff, shop.id, late)).toEqual({ ok: false, reason: "not_missing" });
    expect(ready(await papersPage(as(shop, "owner"), shop.id, {})).missing).toEqual([]);
  });

  it("mechanics, another shop and an unknown payment are refused", async () => {
    expect(await makePaper(as(shop, "mechanic"), shop.id, late)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await makePaper(as(other, "owner"), shop.id, late)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await makePaper(as(shop, "owner"), shop.id, randomUUID())).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("the customer's delete page", () => {
  it("counts the tax papers still missing on this customer's orders, not a slip and not another's", async () => {
    const owner = as(shop, "owner");
    const ben = await createCustomer(shop.id, "Ben Meyer");
    expect(await missingTaxPapers(owner, shop.id, ben)).toEqual({ kind: "ready", data: { on: true, orders: [], count: 0 } });
    const his = await orderFor(shop, ben);
    name(his, "Иван");
    await serverPays(shop, his, 20_000);
    taken(
      await ledger(serviceClient(), "record_deposit", shop, {
        order_id: his, kind: "deposit_in", amount: 1_000, method: "cash",
        source: "system", received_at: "2035-02-01T03:00:00Z",
      }),
    );
    const read = ready(await missingTaxPapers(owner, shop.id, ben));
    expect(read.count).toBe(1);
    expect(read.orders.map((o) => o.id)).toEqual([his]);
    expect(ready(await missingTaxPapers(owner, shop.id, anna)).count).toBe(0);
  });
});

const form = (more: Record<string, string>) => {
  const values: Record<string, string> = {
    legal_name: SELLER.legal_name, address: SELLER.address, vat_registered: "on",
    tax_id: SELLER.tax_id, branch: "head_office", branch_number: "", ...more,
  };
  return (key: string) => values[key] ?? "";
};

describe("Settings › Papers", () => {
  it("only the owner reads and saves", async () => {
    expect((await readPaperSettings(as(other, "owner"), other.id)).kind).toBe("ready");
    const { version } = ready(await readPaperSettings(as(other, "owner"), other.id));
    expect(await savePaperSettings(as(other, "manager"), other.id, form({ version: version! }))).toMatchObject({
      ok: false, errors: { form: "errors.ownerOnly" },
    });
    expect(await switchPapersOn(as(other, "manager"), other.id, null)).toMatchObject({ ok: false });
  });

  it("two owners' pages: the one opened earlier overwrites nothing, whoever saved in between", async () => {
    const two = await createTenant("papers-screens-5", BANGKOK);
    try {
      const db = as(two, "owner");
      const first = await savePaperSettings(db, two.id, form({ version: "", tax_id: "0105558000009" }));
      const opened = ready(await readPaperSettings(db, two.id)).version!;
      expect(first).toEqual({ ok: true, version: opened });
      // A corrects the tax ID; B's page still has the old one and saves a first number.
      const a = await savePaperSettings(db, two.id, form({ version: opened }));
      expect(a).toMatchObject({ ok: true });
      for (const version of [opened, ""])
        expect(await savePaperSettings(db, two.id, form({ version, tax_id: "0105558000009", first_TI: "43" }))).toEqual({
          ok: false, errors: { form: "errors.changed" },
        });
      expect(ready(await readPaperSettings(db, two.id))).toMatchObject({ taxId: SELLER.tax_id, firstNumbers: {} });
      // A goes on in the same page.
      if (a.ok) expect(await savePaperSettings(db, two.id, form({ version: a.version!, first_TI: "43" }))).toMatchObject({ ok: true });
    } finally {
      await deleteTenant(two);
    }
  });

  it("saves the details, the branch's number and the first numbers; each refusal stands at its box", async () => {
    const closed = await createTenant("papers-screens-4", BANGKOK);
    try {
      const db = as(closed, "owner");
      // As a page just opened, unless the test names an older version.
      const save = async (more: Record<string, string>) => {
        const { version } = ready(await readPaperSettings(db, closed.id));
        return savePaperSettings(db, closed.id, form({ version: version ?? "", ...more }));
      };
      expect(await save({ legal_name: "Иван" })).toEqual({ ok: false, errors: { legal_name: "errors.unprintable" } });
      expect(await save({ branch: "branch", branch_number: "12" })).toEqual({ ok: false, errors: { branch_number: "errors.branch" } });
      expect(await save({ first_TI: "0" })).toEqual({ ok: false, errors: { first_TI: "errors.firstNumber" } });
      expect(await save({ legal_name: "x".repeat(201) })).toEqual({ ok: false, errors: { legal_name: "errors.tooLong" } });
      expect(await save({ branch: "branch", branch_number: "00012", first_TI: "43" })).toMatchObject({ ok: true });
      const saved = ready(await readPaperSettings(db, closed.id));
      expect(saved).toMatchObject({ on: null, branch: "00012", vatRegistered: true, firstNumbers: { TI: 43 }, started: [] });
      // Not open yet: refused on every shop until Korn's answers are in.
      expect(await switchPapersOn(db, closed.id, saved.version)).toEqual({ ok: false, reason: "papers_not_open" });
      expect(ready(await readPaperSettings(db, closed.id)).on).toBeNull();
      // Opened by the database's owner. The details changed since the sample was looked at: not switched on.
      openSwitch(closed);
      await save({ legal_name: "Another Name Co., Ltd." });
      expect(await switchPapersOn(db, closed.id, saved.version)).toEqual({ ok: false, reason: "changed" });
      await save({ legal_name: "" });
      const now = ready(await readPaperSettings(db, closed.id));
      expect(await switchPapersOn(db, closed.id, now.version)).toEqual({ ok: false, reason: "detail_missing", details: ["legal_name"] });
      await save({ first_TI: "43" });
      const last = ready(await readPaperSettings(db, closed.id));
      expect(await switchPapersOn(db, closed.id, last.version)).toEqual({ ok: true });
      expect(ready(await readPaperSettings(db, closed.id)).on).not.toBeNull();
      // On: a detail a paper needs can't be emptied, and a series that began keeps its first number.
      expect(await save({ address: "" })).toEqual({ ok: false, errors: { address: "errors.needed" } });
      const o = await makeOrder(closed);
      await addCharge(closed, o, { total: 107_000, groups: [[700, 107_000]] });
      await serverPays(closed, o, 107_000);
      expect((await shopPapers(closed))[0]!.code).toMatch(/-00043$/);
      expect(ready(await readPaperSettings(db, closed.id)).started).toEqual(["TI"]);
      expect(await save({ first_TI: "50" })).toEqual({ ok: false, errors: { first_TI: "errors.started" } });
      expect(await save({ first_TI: "43", legal_name: "New Name Co., Ltd." })).toMatchObject({ ok: true });
    } finally {
      await deleteTenant(closed);
    }
  });
});
