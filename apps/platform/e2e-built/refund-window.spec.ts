// The refund window (one-order-page plan, section 18), in a browser against
// the built app on the new stack, on a phone (375) and a desktop (1280): the
// rows of 18.3, what staff see and what lands in the books. Row 8 (after
// Cancel order) is in order-simple.spec.ts, row 11 (another payment named) in
// lost-answers.spec.ts. The rules are in lib/refund-limit.test.ts and
// tests/db/refund-order*.test.ts.
import { mkdirSync } from "node:fs";
import { expect as baseExpect, test, type Page, type Route } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import th from "../messages/th.json" with { type: "json" };
import { makePeople, removePeople, thb, type People } from "./cash-shop";
import { deposit, papersOn, pay } from "./papers-shop";
import { SalesShop } from "./sales-shop";

const expect = baseExpect.configure({ timeout: 15_000 });
/** Set to a folder to keep pictures. */
const SHOTS = process.env.REFUND_SHOTS;

let people: People | undefined;
let shop: SalesShop;
test.beforeAll(async ({ browser }, { project }) => {
  people = await makePeople(browser, project.use.baseURL!);
});
test.afterAll(async () => {
  await removePeople(people);
});
test.beforeEach(async () => {
  test.setTimeout(180_000);
  shop = await SalesShop.make(people!);
  await papersOn(shop);
});
test.afterEach(async () => {
  await shop?.remove();
});

/** Money as the page writes it for an English reader. */
const M = (baht: number) =>
  new Intl.NumberFormat("en", { style: "currency", currency: "THB" }).format(baht);
const main = (page: Page) => page.getByRole("main");

/** Something the order costs, 7% VAT in it, due at once or days ago. */
const charge = (order: string, baht: number, kind = "booking", ago = 0) => {
  const vat = Math.round((thb(baht) * 7) / 107);
  return shop.run(
    `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit, rate_groups, snapshot)
     values ($1, $2, $3, 'THB', now(), now() - $6 * interval '1 day', $4, $5, 0, $7::jsonb, '{}'::jsonb)`,
    [shop.id, order, kind, thb(baht), vat, ago, JSON.stringify([{ rate_bp: 700, gross: thb(baht), net: thb(baht) - vat, vat }])],
  );
};

/** An order that costs this much, with these payments on it. */
async function order(costs: number, ...paid: (readonly [baht: number, method: string])[]) {
  const { id } = await shop.order("Anna Berg");
  await charge(id, costs);
  const payments: string[] = [];
  for (const [baht, method] of paid) payments.push(await pay(shop, id, baht, method));
  return { id, payments };
}
/** ฿750 paid in cash, and ฿1,500 kept from the deposit for something else. */
async function withKeptDeposit() {
  const { id } = await order(750, [750, "cash"]);
  await charge(id, 1500, "addition");
  const source = await deposit(shop, id, 1500);
  const kept = await withLocalStackDb((c) =>
    c.query<{ a: { ok: boolean } }>("select platform_private.record_deposit($1, $2, false) a", [
      shop.id,
      {
        order_id: id,
        kind: "deposit_capture",
        amount: thb(1500),
        deposit_source_id: source,
        source: "system",
        received_at: new Date().toISOString(),
      },
    ]),
  );
  expect(kept.rows[0].a.ok).toBe(true);
  return id;
}
/** Given back so far, in baht, the oldest first. */
const refunds = async (id: string) =>
  (
    await shop.run(
      `select r.amount::int / 100 baht, r.method, p.method "of" from platform.payments r
         join platform.payments p on p.id = r.refunds_payment_id
        where r.order_id = $1 and r.kind = 'refund' order by p.method, r.amount`,
      [id],
    )
  ).rows.map((r) => `${r.baht} ${r.method} of ${r.of}`);
const sums = async (id: string) =>
  (
    await shop.run(
      "select (a ->> 'total')::int / 100 total, (a ->> 'credit')::int / 100 credit, (a ->> 'balance')::int / 100 balance from (select platform_private.order_money_core($1, $2) || jsonb_build_object('total', (select sum(total) from platform.order_charges where order_id = $2 and status <> 'void')) a) x",
      [shop.id, id],
    )
  ).rows[0];

async function openOrder(page: Page, id: string) {
  await page.goto(`/${shop.slug}/orders/${id}`);
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
}
const refundWindow = (page: Page) => {
  const dialog = page.getByRole("dialog");
  return {
    dialog,
    form: dialog.getByTestId("refund-form"),
    amount: dialog.locator("#refund-amount"),
    of: dialog.locator("#refund-payment"),
    lines: dialog.getByTestId("refund-lines"),
    says: dialog.getByTestId("refusal"),
    press: dialog.getByTestId("refund-form").locator('button[type="submit"]'),
    way: (name: string) => dialog.getByRole("radio", { name, exact: true }),
  };
};
/** Refund, behind the dots. */
async function open(page: Page, id: string) {
  await openOrder(page, id);
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Refund", exact: true }).click();
  const w = refundWindow(page);
  await expect(w.form).toBeVisible();
  return w;
}
/** Nothing wider than the screen or the open window; a picture when asked. */
async function look(page: Page, name: string) {
  const wide = await page.evaluate(() => [
    document.documentElement.scrollWidth - window.innerWidth,
    ...[...document.querySelectorAll("dialog[open]")].map((d) => d.scrollWidth - d.clientWidth),
  ]);
  expect(Math.max(...wide), name).toBeLessThanOrEqual(0);
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png` });
}
/** What becomes of each refund sent, one after the other; then all go through. */
async function onPress(page: Page, ...each: ((route: Route) => Promise<void>)[]) {
  const sent: string[] = [];
  await page.route("**/orders/**", async (route) => {
    const body = route.request().postData() ?? "";
    if (route.request().method() !== "POST" || !body.includes('"idempotencyKey"')) return route.fallback();
    sent.push(body);
    await (each.shift() ?? ((r: Route) => r.continue()))(route);
  });
  return sent;
}
const keyOf = (body: string) => /"idempotencyKey":"([0-9a-f-]{36})"/.exec(body)![1];

for (const width of [375, 1280])
  test.describe(`${width} px`, () => {
    const as = (browser: Parameters<SalesShop["open"]>[0], role: "manager" | "staff" = "manager") =>
      shop.open(browser, role, width, { scale: SHOTS ? 2 : 1 });

    test("rows 1 and 6: ฿200 back on a paid order in one press, its credit note on the row; ฿500 of two cash payments", async ({
      browser,
    }) => {
      const { id } = await order(750, [750, "cash"]);
      const { page, errors } = await as(browser);
      const w = await open(page, id);
      await expect(w.dialog).toContainText(/Order #\d+ · Anna Berg/);
      await expect(w.amount).toHaveValue("");
      await expect(w.press).toHaveText("Refund");
      await expect(w.press).toBeDisabled();
      await w.amount.fill("200");
      await expect(w.lines).toHaveText(`The order then costs ${M(550)} (now ${M(750)}).`);
      await expect(w.of).toHaveCount(0);
      await expect(w.way("Credit card")).toHaveCount(0);
      if (width === 375) {
        expect((await w.press.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        for (const label of await w.form.locator("fieldset label").all())
          expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await look(page, "row-01");
      await w.press.click();
      await expect(w.dialog).toBeHidden();
      expect(await refunds(id)).toEqual(["200 cash of cash"]);
      expect(await sums(id)).toEqual({ total: 550, credit: 0, balance: 0 });
      // The order's own VAT goes down with it: 49.07 on the invoice, less 13.08.
      await expect(main(page)).toContainText(M(35.99));
      const row = main(page).getByRole("listitem").filter({ hasText: "Refund · Cash" });
      await expect(row).toContainText("200.00");
      // The credit note's number, read afterwards.
      await expect(row.getByRole("link").first()).toBeVisible();
      await row.scrollIntoViewIfNeeded();
      await look(page, "row-01-after");

      const two = await order(750, [300, "cash"], [450, "cash"]);
      const again = await open(page, two.id);
      await again.amount.fill("500");
      await expect(again.of).toHaveCount(0);
      await look(page, "row-06");
      await again.press.click();
      await expect(again.dialog).toBeHidden();
      expect(await refunds(two.id)).toEqual(["50 cash of cash", "450 cash of cash"]);
      expect(await sums(two.id)).toEqual({ total: 250, credit: 0, balance: 0 });
      expect(errors).toEqual([]);
    });

    test("rows 2 and 3: what was paid too much goes first, and is filled in", async ({ browser }) => {
      const { page, errors } = await as(browser);
      const more = await order(750, [750, "cash"]);
      await charge(more.id, -100, "difference");
      const w = await open(page, more.id);
      await expect(w.amount).toHaveValue(/^100(\.00)?$/);
      await expect(w.lines).toHaveText(`Paid too much: ${M(100)}.`);
      await look(page, "row-03");
      await w.amount.fill("300");
      await expect(w.lines.locator("p")).toHaveText([
        `${M(100)} was paid too much and goes first.`,
        `The order then costs ${M(450)} (now ${M(650)}).`,
      ]);
      await look(page, "row-02");
      await w.press.click();
      await expect(w.dialog).toBeHidden();
      expect(await sums(more.id)).toEqual({ total: 450, credit: 0, balance: 0 });

      const only = await order(750, [750, "cash"]);
      await charge(only.id, -90, "difference");
      const o = await open(page, only.id);
      await o.press.click();
      await expect(o.dialog).toBeHidden();
      await expect(page.getByTestId("paid-too-much")).toHaveCount(0);
      expect(await sums(only.id)).toEqual({ total: 660, credit: 0, balance: 0 });
      expect(errors).toEqual([]);
    });

    test("rows 4 and 5: what is to pay stays, also with an older charge open, and no moved credit is shown as money; at most", async ({
      browser,
    }) => {
      const { id } = await order(300, [300, "cash"]);
      // The open one is the older one: the credit goes to it first and is moved.
      await charge(id, 450, "addition", 1);
      const { page, errors } = await as(browser);
      const w = await open(page, id);
      await w.amount.fill("301");
      await expect(w.form).toContainText(`At most ${M(300)}.`);
      await expect(w.press).toBeDisabled();
      await look(page, "row-05");
      await w.amount.fill("200");
      await expect(w.lines.locator("p")).toHaveText([
        `The order then costs ${M(550)} (now ${M(750)}).`,
        `To pay stays ${M(450)}.`,
      ]);
      await look(page, "row-04");
      await w.press.click();
      await expect(w.dialog).toBeHidden();
      expect(await sums(id)).toEqual({ total: 550, credit: 0, balance: 450 });
      const moved = await shop.run(
        "select count(*)::int n from platform.payments where order_id = $1 and kind = 'credit_applied'",
        [id],
      );
      expect(moved.rows[0].n).toBeGreaterThan(0);
      await expect(page.getByTestId("history").locator('[data-event="refund"]')).toHaveCount(1);
      await expect(page.getByTestId("history").locator('[data-event="credit_applied"]')).toHaveCount(0);
      await expect(main(page)).not.toContainText("Credit applied");
      await openOrder(page, id);
      await expect(main(page).getByText(M(450)).first()).toBeVisible();
      await look(page, "row-04-after");
      expect(errors).toEqual([]);
    });

    test("rows 7 and 7a: a kept deposit only by hand; both together are two refunds", async ({ browser }) => {
      const { page, errors } = await as(browser);
      const auto = await withKeptDeposit();
      const w = await open(page, auto);
      await w.amount.fill("751");
      await expect(w.form).toContainText(`At most ${M(750)}.`);
      await w.amount.fill("200");
      await expect(w.of.locator("option")).toHaveText(["Automatically", /^From the deposit THB\s1,500\.00 · /]);
      await look(page, "row-07");
      await w.press.click();
      await expect(w.dialog).toBeHidden();
      expect(await refunds(auto)).toEqual(["200 cash of cash"]);

      const both = await withKeptDeposit();
      const b = await open(page, both);
      await b.of.selectOption({ index: 1 });
      await b.amount.fill("2251");
      await expect(b.form).toContainText(`At most ${M(2250)}.`);
      await b.amount.fill("1700");
      await expect(b.lines).toContainText(`${M(1500)} from the deposit, ${M(200)} from the rental's payments.`);
      await look(page, "row-07a");
      await b.press.click();
      await expect(b.dialog).toBeHidden();
      expect(await refunds(both)).toEqual(["200 cash of cash", "1500 cash of deposit"]);
      expect(await sums(both)).toEqual({ total: 550, credit: 0, balance: 0 });
      expect(errors).toEqual([]);
    });

    test("rows 7b and 7c: by card only of the card payment; what was paid too much elsewhere first", async ({
      browser,
    }) => {
      const { page, errors } = await as(browser);
      const card = await order(750, [750, "terminal"]);
      const w = await open(page, card.id);
      await w.amount.fill("200");
      // In cash, or by transfer, no card payment is there to choose.
      await expect(w.way("Cash")).toBeChecked();
      await expect(w.of).toHaveCount(0);
      await w.way("Credit card").check();
      await expect(w.of.locator("option")).toHaveText([/^Credit card THB\s750\.00/]);
      await expect(w.lines).toContainText("First on the terminal. This only notes it.");
      await look(page, "row-07b");
      await w.press.click();
      await expect(w.dialog).toBeHidden();
      expect(await refunds(card.id)).toEqual(["200 terminal of terminal"]);

      // ฿750 by card, and ฿100 in cash too much.
      const mixed = await order(750, [750, "terminal"]);
      await pay(shop, mixed.id, 100, "cash");
      const m = await open(page, mixed.id);
      await m.way("Credit card").check();
      await m.amount.fill("300");
      await m.press.click();
      await expect(m.says).toHaveText(
        `Give back the ${M(100)} paid too much first, in cash or by transfer. Then the card.`,
      );
      expect(await refunds(mixed.id)).toEqual([]);
      await expect(m.amount).toHaveValue("300");
      await look(page, "row-07c");
      // Done as it says: one press for each.
      await m.way("Cash").check();
      await m.amount.fill("100");
      await m.press.click();
      await expect(m.dialog).toBeHidden();
      expect(await refunds(mixed.id)).toEqual(["100 cash of cash"]);

      // All of it by that very card: the card gives back both.
      const same = await order(750, [850, "terminal"]);
      const s = await open(page, same.id);
      await expect(s.way("Credit card")).toBeChecked();
      await s.amount.fill("300");
      await s.press.click();
      await expect(s.dialog).toBeHidden();
      expect(await refunds(same.id)).toEqual(["300 terminal of terminal"]);
      expect(errors).toEqual([]);
    });

    test("rows 9 and 9a: somebody else was quicker: nothing is stored, the new numbers, and only another press gives money back", async ({
      browser,
    }) => {
      const { page } = await as(browser);
      const { id } = await order(750, [750, "cash"]);
      const w = await open(page, id);
      const sent = await onPress(page);
      await w.amount.fill("200");
      await expect(w.lines).toContainText(`now ${M(750)}`);
      // The other tablet.
      const other = await as(browser);
      const o = await open(other.page, id);
      await o.amount.fill("200");
      await o.press.click();
      await expect(o.dialog).toBeHidden();
      expect(await refunds(id)).toEqual(["200 cash of cash"]);

      await w.press.click();
      await expect(w.says).toHaveText(
        `Nothing was refunded. The order now costs ${M(550)}, not ${M(750)}. Check the payments before you press again.`,
      );
      // The amount is typed again: one more press alone gives nothing back.
      await expect(w.amount).toHaveValue("");
      await expect(w.press).toBeDisabled();
      await look(page, "row-09a");
      await w.amount.press("Enter");
      await page.waitForTimeout(1_000);
      expect(sent).toHaveLength(1);
      expect(await refunds(id)).toEqual(["200 cash of cash"]);
      await w.amount.fill("200");
      await expect(w.lines).toHaveText(`The order then costs ${M(350)} (now ${M(550)}).`);
      await expect(w.says).toContainText("Nothing was refunded.");
      await expect(w.press).toBeEnabled();

      // Row 9: a payment comes in: only what is paid too much changed. What
      // it shows then is what it sends.
      await pay(shop, id, 100);
      await w.press.click();
      await expect(w.says).toHaveText(
        `Nothing was refunded. ${M(100)} is paid too much now, not ${M(0)}. Check the payments before you press again.`,
      );
      await expect(w.amount).toHaveValue("");
      await w.amount.fill("200");
      await expect(w.lines.locator("p")).toHaveText([
        `${M(100)} was paid too much and goes first.`,
        `The order then costs ${M(450)} (now ${M(550)}).`,
      ]);
      await look(page, "row-09");
      await w.press.click();
      await expect(w.dialog).toBeHidden();
      expect(new Set(sent.map(keyOf)).size).toBe(3);
      expect(await sums(id)).toEqual({ total: 450, credit: 0, balance: 0 });
      await other.page.context().close();
    });

    test("row 9 with the order not to be read again: the numbers of the answer, and what is to pay stays", async ({
      browser,
    }) => {
      const { id } = await order(750, [500, "cash"]);
      const { page } = await as(browser);
      const w = await open(page, id);
      await w.amount.fill("200");
      await expect(w.lines).toContainText(`To pay stays ${M(250)}.`);
      // Another tablet's refund is stored; this one's next read is lost.
      const other = await as(browser);
      const o = await open(other.page, id);
      await o.amount.fill("100");
      await o.press.click();
      await expect(o.dialog).toBeHidden();
      await other.page.context().close();
      await page.route("**/orders/**", (route) =>
        route.request().method() === "POST" && !(route.request().postData() ?? "").includes('"idempotencyKey"')
          ? route.abort("failed")
          : route.fallback(),
      );
      await w.press.click();
      await expect(w.says).toContainText(`The order now costs ${M(650)}, not ${M(750)}.`);
      await w.amount.fill("200");
      await expect(w.lines.locator("p")).toHaveText([
        `The order then costs ${M(450)} (now ${M(650)}).`,
        `To pay stays ${M(250)}.`,
      ]);
      await look(page, "row-09-not-read");
      expect(await refunds(id)).toEqual(["100 cash of cash"]);
    });

    test("money that was kept can't be given back: the list and At most leave it out from the start", async ({
      browser,
    }) => {
      const { id } = await order(750, [850, "terminal"]);
      const { page, errors } = await as(browser);
      await openOrder(page, id);
      await page.getByTestId("paid-too-much").getByRole("button", { name: "Keep the money" }).click();
      await page.getByRole("button", { name: /^Keep .*100\.00$/ }).click();
      await expect(page.getByTestId("paid-too-much")).toHaveCount(0);
      const w = await open(page, id);
      await w.way("Credit card").check();
      await expect(w.of.locator("option")).toHaveText([/^Credit card THB\s750\.00/]);
      await w.amount.fill("800");
      await expect(w.form).toContainText(`At most ${M(750)}.`);
      await expect(w.press).toBeDisabled();
      await look(page, "kept");
      expect(errors).toEqual([]);
    });

    test("row 10: the answer is lost: the same request again, one refund, the order lowered once", async ({
      browser,
    }) => {
      const { id } = await order(750, [750, "cash"]);
      const { page } = await as(browser);
      const w = await open(page, id);
      const sent = await onPress(page, async (route) => {
        await route.fetch();
        await route.abort("failed");
      });
      await w.amount.fill("200");
      await w.dialog.getByLabel("Reason (if you want)").fill("Late handover");
      await w.press.click();
      const lost = w.dialog.getByTestId("lost-answer");
      await expect(lost).toContainText("Pressing again never saves it twice.");
      await expect(lost).toContainText(`The order then costs ${M(550)} (now ${M(750)}).`);
      await look(page, "row-10");
      await lost.getByRole("button", { name: "Send it again", exact: true }).click();
      await expect(w.dialog).toBeHidden();
      expect(sent).toHaveLength(2);
      expect(sent[1]).toBe(sent[0]);
      expect(await refunds(id)).toEqual(["200 cash of cash"]);
      expect(await sums(id)).toEqual({ total: 550, credit: 0, balance: 0 });
    });

    test("staff who may not refund: nothing in the dots; beside Paid too much: ask a manager", async ({
      browser,
    }) => {
      const { id } = await order(750, [750, "cash"]);
      await charge(id, -100, "difference");
      const { page, errors } = await as(browser, "staff");
      await openOrder(page, id);
      await expect(page.getByTestId("paid-too-much")).toContainText("Ask a manager to refund it.");
      await expect(page.getByTestId("paid-too-much").getByRole("button")).toHaveCount(0);
      await look(page, "ask-a-manager");
      await page.getByRole("button", { name: "More actions", exact: true }).click();
      await expect(page.getByRole("menuitem", { name: "Take payment" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Refund", exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test("in Thai", async ({ browser }) => {
      const id = await withKeptDeposit();
      await charge(id, -100, "difference");
      const { page, errors } = await as(browser);
      await openOrder(page, id);
      await page.context().addCookies([{ name: localeCookie, value: "th", url: page.url() }]);
      await page.reload();
      await page
        .getByTestId("paid-too-much")
        .getByRole("button", { name: th.OrderPage.paidTooMuch.refund, exact: true })
        .click();
      const w = refundWindow(page);
      await w.of.selectOption({ index: 1 });
      await w.amount.fill("1700");
      await expect(w.lines).toContainText("จากเงินมัดจำ");
      await look(page, "thai");
      expect(errors).toEqual([]);
    });
  });
