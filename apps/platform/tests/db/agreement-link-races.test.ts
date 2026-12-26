/**
 * The agreement's link against what else happens at the same moment
 * (migration 20270101004050): two signatures on one link; Sign against
 * Withdraw, a new link, a cancel and a signature on the shop's device, each
 * in both orders where both make sense. Forced as in
 * agreement-races.test.ts: the first is held with its transaction open, the
 * second is seen waiting. No deadlock at the end.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { address, linked, linkRequest, linkRow, SECRET, show, signBy, signCall, signedByLink, withAgreementSecret } from "./agreement-links";
import { answered, type Fields, holdAfter, holdRow, json, waits } from "./customer-merge";
import { deleteTenant, GATE_TIMEOUTS, NEW_STACK, type TestTenant } from "./helpers";
import { deadlocks } from "./order-status";
import { countOf, offerOf, request, shopWithTerms, stored } from "./signed-agreements";

vi.setConfig(GATE_TIMEOUTS);
withAgreementSecret();
let shop: TestTenant;
let owner: string;
let staff: string;
let before: number;
beforeAll(async () => {
  shop = await shopWithTerms("agreement-link-races");
  owner = shop.members.owner.id;
  staff = shop.members.staff.id;
  before = deadlocks();
}, 120_000);
afterAll(async () => {
  expect(deadlocks()).toBe(before);
  await deleteTenant(shop);
}, 120_000);

const OVER = { ok: false, reason: "over" };
const signSql = (link: string, sent: Fields) =>
  `public.sign_agreement_link('${SECRET}', '${link}', '${address()}', ${json(sent)})`;
async function scene() {
  const s = await linked(shop);
  const shown = await show(s.link.secret);
  const sent = linkRequest(shown);
  return {
    ...s, shown, sent, signing: signSql(s.link.secret, sent),
    withdrawing: `platform.withdraw_agreement_link('${shop.id}', '${s.link.id}')`,
    making: `platform.make_agreement_link('${shop.id}', '${s.orderId}')`,
  };
}

describe("two signatures on one link", () => {
  it("two pages: the second waits, signs nothing and is told so", async () => {
    const s = await scene();
    const first = await holdAfter(null, s.signing);
    const second = await waits(null, signSql(s.link.secret, linkRequest(s.shown)));
    expect(answered(await first.finish())).toEqual({ ok: true });
    expect(answered(await second.run)).toEqual({ ok: false, reason: "key_used" });
    expect(countOf(s.orderId)).toBe(1);
  });
  it("one page sent twice: both hear ok, one agreement", async () => {
    const s = await scene();
    const first = await holdAfter(null, s.signing);
    const second = await waits(null, s.signing);
    expect(answered(await first.finish())).toEqual({ ok: true });
    expect(answered(await second.run)).toEqual({ ok: true });
    expect(countOf(s.orderId)).toBe(1);
  });
});

describe("Sign and Withdraw", () => {
  it("Sign first: Withdraw waits, and is told that it is signed", async () => {
    const s = await scene();
    const signing = await holdAfter(null, s.signing);
    const withdrawing = await waits(staff, s.withdrawing);
    expect(answered(await signing.finish())).toEqual({ ok: true });
    expect(answered(await withdrawing.run)).toEqual({ ok: false, reason: "signed" });
    expect(countOf(s.orderId)).toBe(1);
  });
  it("Withdraw first: Sign waits, and nothing is signed", async () => {
    const s = await scene();
    const withdrawing = await holdAfter(staff, s.withdrawing);
    const signing = await waits(null, s.signing);
    expect(answered(await withdrawing.finish())).toEqual({ ok: true });
    expect(answered(await signing.run)).toEqual(OVER);
    expect(countOf(s.orderId)).toBe(0);
  });
  it("Withdraw and erase first: the page sent again waits, hears that it is over, and nothing comes back", async () => {
    const s = await signedByLink(shop);
    const erasing = await holdAfter(owner, `platform.withdraw_agreement('${shop.id}', '${s.id}')`);
    const again = await waits(null, signSql(s.link.secret, s.sent));
    expect(answered(await erasing.finish())).toEqual({ ok: true });
    expect(answered(await again.run)).toEqual(OVER);
    expect(stored(s.id)).toMatchObject({ name: null, phone: null });
    expect(countOf(s.orderId)).toBe(1);
  });
});

describe("Sign and a new link", () => {
  it("the new link first: the old one signs nothing", async () => {
    const s = await scene();
    const making = await holdAfter(staff, s.making);
    const signing = await waits(null, s.signing);
    expect(answered(await making.finish())).toMatchObject({ ok: true });
    expect(answered(await signing.run)).toEqual(OVER);
    expect(countOf(s.orderId)).toBe(0);
  });
  it("Sign first: the new link is made after it, and the old one stays signed", async () => {
    const s = await scene();
    const signing = await holdAfter(null, s.signing);
    const making = await waits(staff, s.making);
    expect(answered(await signing.finish())).toEqual({ ok: true });
    expect(answered(await making.run)).toMatchObject({ ok: true });
    expect(linkRow(s.link.id).ended).toBe("signed");
  });
  it("two links at the same moment: one open, the later one", async () => {
    const s = await scene();
    const first = await holdAfter(staff, s.making);
    const second = await waits(owner, s.making);
    const a = answered(await first.finish()) as unknown as { secret: string };
    const b = answered(await second.run) as unknown as { secret: string };
    expect(await show(a.secret)).toEqual(OVER);
    expect((await show(b.secret)).ok).toBe(true);
  });
});

describe("Sign by link and Sign on the shop's device", () => {
  it("the device first: the link waits, and is over", async () => {
    const s = await scene();
    const device = await holdAfter(staff, `platform.sign_agreement('${shop.id}', ${json(request(s.orderId, await offerOf(shop, s.orderId)))})`);
    const signing = await waits(null, s.signing);
    expect(answered(await device.finish())).toMatchObject({ ok: true });
    expect(answered(await signing.run)).toEqual(OVER);
    expect(countOf(s.orderId)).toBe(1);
  });
});

describe("a busy lock", () => {
  it("answers try_again, nothing stored and no try counted; then it goes", async () => {
    const s = await scene();
    const busy = await holdRow(`select 1 from platform.orders where id = '${s.orderId}' for update;`);
    // Supabase ends a call without a sign-in after 3 seconds, before the lock's
    // 6: lib/agreement/link.ts tells the customer the same (link.test.ts).
    const { data, error } = await signCall(s.link.secret, s.sent);
    if (NEW_STACK) expect(data).toEqual({ ok: false, reason: "try_again" });
    else expect(error?.code).toBe("57014");
    await busy.release();
    expect(linkRow(s.link.id)).toMatchObject({ ended: null, refused: 0 });
    expect(await signBy(s.link.secret, s.sent)).toEqual({ ok: true });
  });
});
