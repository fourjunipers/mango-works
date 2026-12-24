/**
 * Papers: all the credit notes of one invoice together (migrations
 * 20270101003210 and 20270101003220; apps/platform/lib/papers).
 *
 * THE FAULT. 300.00 is paid with 7% inside: net 280.37, VAT 19.63. Refunded
 * are 100.00 (net 93.46, VAT 6.54) and later 200.00 (net 186.92, VAT 13.08
 * by the formula). The nets add up to 280.38, one satang more than the
 * invoice: the second credit note could never be made.
 *
 * THE RULE (platform_private.refund_vat(), the one place that decides it):
 * all refunds of an invoice together never take more net or more VAT of a
 * rate than the invoice has, and the one that empties the rate takes exactly
 * what is left. VAT = the formula's, but at least (gross less the net left)
 * and at most the VAT left; net = gross less VAT. The row keeps what its
 * invoice had left (platform.payments.invoice_left), the credit note prints
 * nothing of it but carries it (content.corrects.invoice_left), and the
 * drawing's check works the same rule out from that.
 *
 * Every credit note here is read as the app reads it, passes parsePaper()
 * and is drawn by drawPaper().
 */
import { afterAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import type { Paper as DrawnPaper } from "../../lib/papers/content";
import { drawPaper } from "../../lib/papers/draw";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  brokenInvariants,
  ledger,
  makeOrder,
  payments,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";
import {
  brokenChecks,
  openSwitch,
  orderDocuments,
  type Paper,
  papers,
  saveSettings,
  SELLER,
} from "./papers";

const service = serviceClient();
const tenants: TestTenant[] = [];
const unchecked = new Set<string>();
const DAY = 86_400_000;
const START = Date.parse("2035-03-05T03:00:00Z");

const BANGKOK = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};
const TOKYO = {
  country: "JP",
  currency: "JPY",
  locale: "ja-JP",
  timezone: "Asia/Tokyo",
};

async function shop(label: string, place = BANGKOK) {
  const tenant = await createTenant(label, place);
  tenants.push(tenant);
  openSwitch(tenant);
  const called = await saveSettings(tenant.members.owner.db, tenant, {
    ...SELLER,
    vat_registered: true,
    switch_on: true,
  });
  if (!called.data?.ok)
    throw new Error(JSON.stringify(called.data ?? called.error));
  return tenant;
}

let bangkokShop: Promise<TestTenant> | undefined;
const bangkok = () => (bangkokShop ??= shop("notes-bkk"));

/** Both halves: read as the app reads it, parsed, drawn. */
async function drawn(tenant: TestTenant, documentId: string): Promise<DrawnPaper> {
  const { data, error } = await tenant.members.staff.db.rpc(
    "document_view" as never,
    { p_tenant_id: tenant.id, p_document_id: documentId } as never,
  );
  if (error) throw new Error(error.message);
  const answer = data as unknown as { ok: boolean; paper?: unknown };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  const paper = parsePaper(answer.paper);
  const pdf = await drawPaper(answer.paper, { test: true, copy: false });
  expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  return paper;
}

type Part = [rate: number | null, gross: number];

/**
 * One order, one payment: a charge for each part of the invoice, and a
 * credit charge for each (the oldest is refunded first).
 */
async function invoiced(tenant: TestTenant, parts: Part[]) {
  const order = await makeOrder(tenant);
  for (const [rate, gross] of parts)
    await addCharge(tenant, order, {
      kind: rate === null ? "addition" : "booking",
      total: gross,
      groups: rate === null ? [] : [[rate, gross]],
    });
  const paid = await serverPays(
    tenant,
    order,
    parts.reduce((sum, p) => sum + p[1], 0),
    { received_at: new Date(START).toISOString() },
  );
  for (const [rate, gross] of parts)
    await addCharge(tenant, order, {
      kind: "difference",
      total: -gross,
      groups: rate === null ? [] : [[rate, -gross]],
    });
  return { order, payment: paid.payment_id };
}

let refundsMade = 0;
/** The server's refund, each a day after the one before. */
async function refund(tenant: TestTenant, order: string, amount: number) {
  refundsMade++;
  return taken(
    await ledger(service, "record_refund", tenant, {
      order_id: order,
      amount,
      method: "cash",
      source: "system",
      received_at: new Date(START + refundsMade * DAY).toISOString(),
    }),
  );
}

type Sums = Record<string, { gross: number; net: number; vat: number }>;
const add = (
  sums: Sums,
  groups: { rate_bp: number | null; gross: number | string; net: number | string; vat: number | string }[],
) => {
  for (const g of groups) {
    const at = (sums[String(g.rate_bp)] ??= { gross: 0, net: 0, vat: 0 });
    at.gross += Number(g.gross);
    at.net += Number(g.net);
    at.vat += Number(g.vat);
  }
  return sums;
};

/**
 * What must hold of an order with one invoice. Every refund has its credit
 * note (a refund with no VAT in it: a refund receipt that names the
 * invoice) and none is missing. Rate by rate, the notes together never exceed
 * the invoice in gross, net or VAT, and equal it when `all` was refunded.
 * The ledger's rows say the same as the papers. Each note's figures start
 * where the one before ended, add up, and "right" is never below 0. Every
 * paper is drawn. Answers the notes, oldest first.
 */
async function held(tenant: TestTenant, order: string, { all }: { all: boolean }) {
  const rows = await papers(order);
  const invoice = rows.find((p) => p.kind === "TI")!;
  const notes = rows.filter((p) => p.kind === "CN" || p.kind === "RF");
  const ledgerRows = await payments(order);
  const refunds = ledgerRows.filter((p) => p.kind === "refund");
  const context = `order ${order}`;
  expect(invoice, context).toBeDefined();
  expect(notes.length, context).toBe(refunds.length);
  const listed = await orderDocuments(tenant.members.owner.db, tenant, order);
  expect(
    listed.payments?.filter((p) => p.paper === "missing"),
    context,
  ).toEqual([]);

  const has = add({}, invoice.content.rate_groups);
  const gone: Sums = {};
  const ledgerGone: Sums = {};
  let running = invoice.content.rate_groups.reduce((sum, g) => sum + g.net, 0);
  for (const note of notes) {
    expect(note.corrects_document_id, context).toBe(invoice.id);
    add(gone, note.content.rate_groups);
    const net = note.content.rate_groups.reduce((sum, g) => sum + g.net, 0);
    const taxed = note.content.rate_groups.some((g) => (g.rate_bp ?? 0) > 0);
    expect(note.kind, `${context} ${note.code}`).toBe(taxed ? "CN" : "RF");
    expect(note.content.corrects!.number, context).toBe(invoice.code);
    expect(
      note.content.corrects!.figures,
      `${context} ${note.code}`,
    ).toEqual(
      taxed ? { original: running, difference: net, right: running - net } : null,
    );
    expect(running - net, `${context} ${note.code}`).toBeGreaterThanOrEqual(0);
    running -= net;
    for (const g of note.content.rate_groups) {
      expect(g.net, `${context} ${note.code}`).toBeGreaterThanOrEqual(0);
      expect(g.vat, `${context} ${note.code}`).toBeGreaterThanOrEqual(0);
    }
  }
  for (const row of refunds) add(ledgerGone, row.rate_groups ?? []);
  expect(ledgerGone, context).toEqual(gone);
  for (const [rate, sum] of Object.entries(gone)) {
    const of = has[rate];
    expect(of, `${context} rate ${rate}`).toBeDefined();
    for (const part of ["gross", "net", "vat"] as const)
      expect(sum[part], `${context} rate ${rate} ${part}`).toBeLessThanOrEqual(of[part]);
  }
  if (all) {
    expect(gone, context).toEqual(has);
    expect(running, context).toBe(0);
  }
  for (const row of rows) await drawn(tenant, row.id);
  return notes;
}

afterAll(async () => {
  try {
    for (const tenant of tenants) {
      if (unchecked.has(tenant.id)) continue;
      expect(brokenChecks(tenant)).toEqual([]);
      expect(brokenInvariants(tenant)).toEqual([]);
    }
  } finally {
    for (const tenant of tenants) await deleteTenant(tenant);
  }
}, 240_000);

describe("all the refunds of an invoice together never take more than the invoice has", () => {
  it("300.00 with 7% inside, refunded as 100.00 and 200.00: the second credit note is made, with VAT 13.09 and net 186.91, exactly what is left", async () => {
    const bkk = await bangkok();
    const { order, payment } = await invoiced(bkk, [[700, 30000]]);
    await refund(bkk, order, 10000);
    await refund(bkk, order, 20000);
    const [first, second] = await held(bkk, order, { all: true });
    expect(first.content.rate_groups).toEqual([
      { rate_bp: 700, gross: 10000, net: 9346, vat: 654 },
    ]);
    expect(second.content.rate_groups).toEqual([
      { rate_bp: 700, gross: 20000, net: 18691, vat: 1309 },
    ]);
    expect(first.content.corrects).toMatchObject({
      figures: { original: 28037, difference: 9346, right: 18691 },
      invoice_left: [{ rate_bp: 700, net: 28037, vat: 1963 }],
      earlier: [],
    });
    expect(second.content.corrects).toMatchObject({
      figures: { original: 18691, difference: 18691, right: 0 },
      invoice_left: [{ rate_bp: 700, net: 18691, vat: 1309 }],
      earlier: [first.code],
    });
    // The ledger is right too: the rows say what the notes say.
    const rows = (await payments(order)).filter((p) => p.kind === "refund");
    expect(rows.map((r) => r.rate_groups)).toEqual([
      [{ rate_bp: 700, gross: "10000", net: "9346", vat: "654" }],
      [{ rate_bp: 700, gross: "20000", net: "18691", vat: "1309" }],
    ]);
    expect(rows.every((r) => r.refunds_payment_id === payment)).toBe(true);
    expect(
      (rows as unknown as { invoice_left: unknown }[]).map((r) => r.invoice_left),
    ).toEqual([
      [{ rate_bp: 700, net: "28037", vat: "1963" }],
      [{ rate_bp: 700, net: "18691", vat: "1309" }],
    ]);
  }, 120_000);

  it("400 = 200 + 200, 800 = 100 + 700, 900 = 200 + 700 and 300 = 200 + 100, in baht: every second credit note is made and the two add up to the invoice", async () => {
    const bkk = await bangkok();
    for (const [a, b] of [
      [200, 200],
      [100, 700],
      [200, 700],
      [200, 100],
    ]) {
      const { order } = await invoiced(bkk, [[700, (a + b) * 100]]);
      await refund(bkk, order, a * 100);
      await refund(bkk, order, b * 100);
      const notes = await held(bkk, order, { all: true });
      expect(notes.length, `${a} + ${b}`).toBe(2);
    }
  }, 240_000);

  it("three refunds, and ten in uneven parts, of one invoice: every note is made, none takes a rate below what is left, and together they are the invoice", async () => {
    const bkk = await bangkok();
    const three = await invoiced(bkk, [[700, 100000]]);
    for (const part of [33333, 33333, 33334]) await refund(bkk, three.order, part);
    expect((await held(bkk, three.order, { all: true })).length).toBe(3);

    // Ten: small parts whose VAT rounds up each time, then the rest.
    const ten = await invoiced(bkk, [[700, 10700]]);
    const parts = [8, 8, 8, 8, 8, 8, 8, 23, 1, 10620];
    for (const part of parts) await refund(bkk, ten.order, part);
    const notes = await held(bkk, ten.order, { all: true });
    expect(notes.length).toBe(10);
    // Not all refunded: the same holds, short of the invoice.
    const some = await invoiced(bkk, [[700, 10700]]);
    for (const part of [8, 8, 8, 8, 8, 8, 8, 8, 8, 8]) await refund(bkk, some.order, part);
    expect((await held(bkk, some.order, { all: false })).length).toBe(10);
  }, 240_000);

  it("an invoice with 7% and no VAT in it: each rate is held to what the invoice has of it", async () => {
    const bkk = await bangkok();
    const { order } = await invoiced(bkk, [
      [700, 30000],
      [null, 20000],
    ]);
    // 100.00 at 7%; then 200.00 at 7% with 50.00 without; then the rest.
    await refund(bkk, order, 10000);
    await refund(bkk, order, 25000);
    await refund(bkk, order, 15000);
    const notes = await held(bkk, order, { all: true });
    expect(notes.map((n) => n.content.rate_groups)).toEqual([
      [{ rate_bp: 700, gross: 10000, net: 9346, vat: 654 }],
      [
        { rate_bp: 700, gross: 20000, net: 18691, vat: 1309 },
        { rate_bp: null, gross: 5000, net: 5000, vat: 0 },
      ],
      [{ rate_bp: null, gross: 15000, net: 15000, vat: 0 }],
    ]);
    // The last gives back no VAT: a refund receipt that names the invoice.
    expect(notes.map((n) => n.kind)).toEqual(["CN", "CN", "RF"]);
    expect(notes[2].content.corrects).toMatchObject({
      figures: null,
      invoice_left: null,
      earlier: [notes[0].code, notes[1].code],
    });
  }, 120_000);

  it("in yen, 100 with 10% inside as 50 and 50: VAT 5 and then 4, not 5 twice", async () => {
    const tokyo = await shop("notes-tokyo", TOKYO);
    const { order } = await invoiced(tokyo, [[1000, 100]]);
    await refund(tokyo, order, 50);
    await refund(tokyo, order, 50);
    const notes = await held(tokyo, order, { all: true });
    expect(notes.map((n) => n.content.rate_groups)).toEqual([
      [{ rate_bp: 1000, gross: 50, net: 45, vat: 5 }],
      [{ rate_bp: 1000, gross: 50, net: 46, vat: 4 }],
    ]);
    const thirds = await invoiced(tokyo, [[1000, 1000]]);
    for (const part of [333, 333, 334]) await refund(tokyo, thirds.order, part);
    await held(tokyo, thirds.order, { all: true });
  }, 120_000);

  it("a write-off between two refunds counts: 600.00 paid, 100.00 refunded, 300.00 written off, 200.00 refunded; the last note takes what is left", async () => {
    const bkk = await bangkok();
    const order = await makeOrder(bkk);
    await addCharge(bkk, order, { total: 30000, groups: [[700, 30000]] });
    const second = await addCharge(bkk, order, { total: 30000, groups: [[700, 30000]] });
    await serverPays(bkk, order, 60000, { received_at: new Date(START).toISOString() });
    await addCharge(bkk, order, { kind: "difference", total: -10000, groups: [[700, -10000]] });
    await refund(bkk, order, 10000);
    // The second charge is taken off: its 300.00 is unplaced, and written off.
    await setChargeStatus(second, "void");
    const written = await bkk.members.owner.db.rpc(
      "write_off_credit" as never,
      { p_tenant_id: bkk.id, p_order_id: order } as never,
    );
    expect(written.error).toBeNull();
    expect(written.data).toMatchObject({ ok: true });
    await addCharge(bkk, order, { kind: "difference", total: -20000, groups: [[700, -20000]] });
    await refund(bkk, order, 20000);

    const rows = await payments(order);
    const invoice = rows.find((p) => p.kind === "payment")!;
    const out = add(
      {},
      rows.filter((p) => ["refund", "credit_write_off"].includes(p.kind)).flatMap((p) => p.rate_groups ?? []),
    );
    // 560.75 and 39.25: refund 93.46 + 6.54, write-off 280.37 + 19.63, and
    // the last refund what is left, 186.92 + 13.08.
    expect(invoice.rate_groups).toEqual([
      { rate_bp: 700, gross: "60000", net: "56075", vat: "3925" },
    ]);
    expect(out).toEqual({ "700": { gross: 60000, net: 56075, vat: 3925 } });
    const notes = (await papers(order)).filter((p) => p.kind === "CN");
    expect(notes.length).toBe(2);
    expect(notes[1].content.corrects).toMatchObject({
      invoice_left: [{ rate_bp: 700, net: 18692, vat: 1308 }],
    });
    for (const row of await papers(order)) await drawn(bkk, row.id);
  }, 120_000);

  it("a write-off that took the satang first: 300.00 paid, 100.00 refunded, 100.00 written off, 100.00 refunded; the last refund takes 93.45 and 6.55", async () => {
    const bkk = await bangkok();
    const order = await makeOrder(bkk);
    await addCharge(bkk, order, { total: 20000, groups: [[700, 20000]] });
    const second = await addCharge(bkk, order, { total: 10000, groups: [[700, 10000]] });
    await serverPays(bkk, order, 30000, { received_at: new Date(START).toISOString() });
    await addCharge(bkk, order, { kind: "difference", total: -10000, groups: [[700, -10000]] });
    await refund(bkk, order, 10000);
    await setChargeStatus(second, "void");
    const written = await bkk.members.owner.db.rpc(
      "write_off_credit" as never,
      { p_tenant_id: bkk.id, p_order_id: order } as never,
    );
    expect(written.data).toMatchObject({ ok: true });
    await addCharge(bkk, order, { kind: "difference", total: -10000, groups: [[700, -10000]] });
    await refund(bkk, order, 10000);
    const refunds = (await payments(order)).filter((p) => p.kind === "refund");
    expect(refunds.map((r) => r.rate_groups)).toEqual([
      [{ rate_bp: 700, gross: "10000", net: "9346", vat: "654" }],
      [{ rate_bp: 700, gross: "10000", net: "9345", vat: "655" }],
    ]);
    const notes = (await papers(order)).filter((p) => p.kind === "CN");
    expect(notes.length).toBe(2);
    for (const row of await papers(order)) await drawn(bkk, row.id);
  }, 120_000);
});

describe("over random invoices", () => {
  it("however an invoice is refunded, in whatever parts: the credit notes together never exceed it in net, VAT or gross, equal it when all is refunded, and every one is drawn", async () => {
    const random = await shop("notes-random");
    let state = 20351224;
    const next = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const whole = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
    let notes = 0;
    let moved = 0;
    let whole_ = 0;
    for (let n = 0; n < 26; n++) {
      const taxed = n % 5 === 0 ? whole(1, 60) : whole(1, 3000) * 100 + (n % 3 === 0 ? whole(0, 99) : 0);
      const parts: Part[] = [[700, taxed]];
      if (n % 4 === 1) parts.push([null, whole(1, 500) * 100]);
      if (n % 7 === 3) parts.unshift([1000, whole(1, 900) * 50]);
      const total = parts.reduce((sum, p) => sum + p[1], 0);
      const { order } = await invoiced(random, parts);
      const all = n % 3 !== 2;
      let left = all ? total : whole(1, total);
      const count = whole(1, 7);
      for (let i = 0; i < count && left > 0; i++) {
        const amount = i === count - 1 ? left : whole(1, Math.max(1, Math.ceil(left / 2)));
        await refund(random, order, amount);
        left -= amount;
      }
      const made = await held(random, order, { all: all });
      notes += made.length;
      if (all) whole_++;
      // How often the rule moved a satang: a group whose VAT is not the formula's.
      moved += Number(
        sqlValue(`
          select count(*) from platform.payments p,
            jsonb_array_elements(p.rate_groups) g(value)
          where p.order_id = '${order}' and p.kind = 'refund'
            and g.value is distinct from (platform_private.payment_vat(jsonb_build_array(g.value)) -> 0);`),
      );
    }
    process.stderr.write(
      `random invoices: ${notes} credit notes, ${whole_} invoices refunded whole, ${moved} groups moved by the rule\n`,
    );
    expect(notes).toBeGreaterThan(60);
    expect(moved).toBeGreaterThan(3);
  }, 900_000);
});

describe("the two checks give the same answer", () => {
  it("what platform_private.refund_vat() says for a rate, an amount and what the invoice has left is what the drawing takes on a credit note, and one unit beside it is refused; with nothing said of the invoice, only the formula's", async () => {
    const bkk = await bangkok();
    const { order } = await invoiced(bkk, [[700, 30000]]);
    await refund(bkk, order, 10000);
    const note = (await papers(order)).find((p) => p.kind === "CN")!;
    const paper = await drawn(bkk, note.id);

    type Case = { gross: number; rate: number; net: number; vat: number };
    const cases: Case[] = [];
    let seed = 20351225;
    const next = (most: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * most);
    };
    for (const rate of [700, 1000, 1, 2500]) {
      for (let i = 0; i < 300; i++) {
        const gross = 1 + next(i % 3 === 0 ? 40 : 300_000);
        const formula = Math.round((gross * rate) / (10000 + rate));
        // Around the edges: the invoice has about this much left, a little
        // more, far more, less than the refund, or a satang below zero.
        const kind = i % 6;
        const vat = kind === 5 ? -1 : Math.max(0, formula + next(7) - 3);
        const net =
          kind === 0
            ? gross - vat
            : kind === 1
              ? Math.max(0, gross - vat + next(5) - 2)
              : kind === 2
                ? gross * 3
                : kind === 3
                  ? next(gross)
                  : kind === 4
                    ? -1
                    : gross + 5;
        cases.push({ gross, rate, net, vat });
      }
    }
    const ask = (left: boolean) =>
      sqlValue(`
        select string_agg(
          (platform_private.refund_vat(
            ${left ? "jsonb_build_array(jsonb_build_object('rate_bp', c.rate, 'net', c.net::text, 'vat', c.vat::text))" : "null"},
            jsonb_build_array(jsonb_build_object('rate_bp', c.rate, 'gross', c.gross::text))) -> 0 ->> 'vat'),
          ',' order by c.n)
        from unnest(
          array[${cases.map((c) => c.gross).join(",")}]::bigint[],
          array[${cases.map((c) => c.rate).join(",")}]::integer[],
          array[${cases.map((c) => c.net).join(",")}]::bigint[],
          array[${cases.map((c) => c.vat).join(",")}]::bigint[]) with ordinality c(gross, rate, net, vat, n);`)
        .split(",")
        .map(Number);
    const ruled = ask(true);
    const formula = ask(false);
    expect(ruled.length).toBe(cases.length);

    const noteWith = (c: Case, vat: number, left: boolean) => ({
      ...paper,
      total: c.gross,
      content: {
        ...paper.content,
        lines: [{ ...paper.content.lines[0], amount: c.gross, rates: [c.rate] }],
        rate_groups: [{ rate_bp: c.rate, gross: c.gross, net: c.gross - vat, vat }],
        corrects: {
          ...paper.content.corrects!,
          figures: { original: c.gross * 4, difference: c.gross - vat, right: c.gross * 4 - (c.gross - vat) },
          invoice_left: left ? [{ rate_bp: c.rate, net: c.net, vat: c.vat }] : null,
        },
      },
    });
    const takes = (value: unknown) => {
      try {
        parsePaper(value);
        return true;
      } catch {
        return false;
      }
    };
    let moved = 0;
    for (const [i, c] of cases.entries()) {
      const at = `${c.gross} at ${c.rate}, left ${c.net} + ${c.vat}`;
      expect(ruled[i], at).toBeGreaterThanOrEqual(0);
      expect(ruled[i], at).toBeLessThanOrEqual(c.gross);
      expect(takes(noteWith(c, ruled[i], true)), at).toBe(true);
      expect(takes(noteWith(c, ruled[i] + 1, true)), `${at}, +1`).toBe(false);
      if (ruled[i] > 0)
        expect(takes(noteWith(c, ruled[i] - 1, true)), `${at}, -1`).toBe(false);
      // Nothing said of the invoice: the formula alone.
      expect(takes(noteWith(c, formula[i], false)), `${at}, formula`).toBe(true);
      if (ruled[i] !== formula[i]) {
        moved++;
        expect(takes(noteWith(c, ruled[i], false)), `${at}, no left`).toBe(false);
        // The rule moves VAT only towards what the invoice has left.
        expect(c.gross, at).toBeLessThanOrEqual(c.net + c.vat);
      }
    }
    expect(moved).toBeGreaterThan(100);
  }, 240_000);

  it("a refund row whose VAT is not what the rule says for what its invoice had left gets no credit note, and says why; the rule's own VAT is taken only with what was left written beside it", async () => {
    // A shop of its own: its rows are not the ledger's, so its sums are not checked.
    const bkk = await shop("notes-odd");
    unchecked.add(bkk.id);
    const { order, payment } = await invoiced(bkk, [[700, 30000]]);
    // Rows written past the ledger's functions, as only the database's owner can.
    const odd = (amount: number, net: number, vat: number, left: string) =>
      sqlValue(`
        insert into platform.payments (
          tenant_id, order_id, kind, method, amount, currency, source, received_at,
          refunds_payment_id, rate_groups, invoice_left)
        values ('${bkk.id}', '${order}', 'refund', 'cash', ${amount}, 'THB', 'system',
          '${new Date(START + DAY).toISOString()}', '${payment}',
          '[{"rate_bp": 700, "gross": "${amount}", "net": "${net}", "vat": "${vat}"}]'::jsonb,
          ${left})
        returning id;`).split("\n")[0];
    const why = async (id: string) =>
      (
        await bkk.members.manager.db.rpc(
          "make_missing_paper" as never,
          { p_tenant_id: bkk.id, p_payment_id: id } as never,
        )
      ).data;
    const notes = async () => (await papers(order)).filter((p) => p.kind === "CN");
    // 100.00 holds 6.54; 6.55 is neither the formula's nor the rule's here.
    const off = odd(10000, 9345, 655, `'[{"rate_bp": 700, "net": "28037", "vat": "1963"}]'::jsonb`);
    expect(await why(off)).toEqual({ ok: false, reason: "paper_failed", why: "paper_vat_not_formula" });
    // 200.00 with 13.09: the rule's when 186.91 and 13.09 were left, but
    // the row does not say what was left.
    const unsaid = odd(20000, 18691, 1309, "null");
    expect(await why(unsaid)).toEqual({ ok: false, reason: "paper_failed", why: "paper_vat_not_formula" });
    expect(await notes()).toEqual([]);
    // The same with what was left beside it: made, and drawn.
    const said = odd(20000, 18691, 1309, `'[{"rate_bp": 700, "net": "18691", "vat": "1309"}]'::jsonb`);
    const made = await notes();
    expect(made.map((n) => n.payment_id)).toEqual([said]);
    await drawn(bkk, made[0].id);
  }, 120_000);

  it("a payment's own paper is held to the formula exactly, as before: a tax invoice never carries what an invoice has left", async () => {
    const bkk = await bangkok();
    const { order } = await invoiced(bkk, [[700, 30000]]);
    const invoice = (await papers(order)).find((p) => p.kind === "TI")! as Paper;
    const paper = await drawn(bkk, invoice.id);
    expect(paper.content.corrects).toBeNull();
    const off = {
      ...paper,
      content: {
        ...paper.content,
        rate_groups: [{ rate_bp: 700, gross: 30000, net: 28036, vat: 1964 }],
      },
    };
    expect(() => parsePaper(off)).toThrow();
  }, 120_000);
});
