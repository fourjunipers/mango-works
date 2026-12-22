/**
 * Customer profiles, PR 1: two writers of one customer, and a request that
 * can't be read while the row is held (migration 20270101001600; the plan's
 * race R1 and pin P4; root CLAUDE.md, lock order 3.6).
 *
 * save_customer() and set_customer_flag() each take their one customer row
 * `for no key update` and nothing else, so two writers of a customer take
 * turns at that row. Nothing here is left to chance: one real session saves
 * and is held at a gate with the row in hand, the second is started and seen
 * waiting for the row, then the gate is opened and each answer is asserted.
 *
 * Every key and type of a request is checked before the row is asked for,
 * so a request that can't be read is refused at once, with the row held by
 * someone else: it never waits behind them.
 *
 * Its own shop; people are made up.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  type Db,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  serviceClient,
  sqlBackground,
  stillHolding,
  type TestTenant,
} from "./helpers";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
const service = serviceClient();
const tag = Math.random().toString(36).slice(2, 8);

type Fields = Record<string, unknown>;

async function customer(name: string): Promise<{ id: string; updated_at: string }> {
  const made = await service
    .from("customers")
    .insert({ tenant_id: shop.id, full_name: name })
    .select("id, updated_at");
  if (made.error) throw new Error(made.error.message);
  return made.data[0];
}

const rowOf = async (id: string) => {
  const found = await service.from("customers").select("*").eq("id", id);
  if (found.error) throw new Error(found.error.message);
  return found.data[0] as unknown as Fields & { updated_at: string };
};

/** A call of `fn` as a member, in a session of its own; `marker` is found in its statement. */
const asMember = (
  userId: string,
  fn: "save_customer" | "set_customer_flag",
  request: Fields,
  marker: string,
  hold = "",
) => {
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  return sqlBackground(
    [
      "begin;",
      `select set_config('request.jwt.claims', '${claims}', true);`,
      `select platform.${fn}('${shop.id}', $req$${JSON.stringify(request)}$req$::jsonb)::text /* ${marker} */;`,
      hold,
      "commit;",
    ].join("\n"),
  );
};

/** The function's answer, from what the session printed. */
const answerOf = (run: { out: string; failed: string }) => {
  expect(run.failed).toBe("");
  // The session also prints the claims it set: the answer is the line with `ok`.
  for (const line of run.out.split("\n")) {
    if (!line.startsWith("{")) continue;
    const parsed = JSON.parse(line) as Fields;
    if (typeof parsed.ok === "boolean")
      return parsed as Fields & { ok: boolean; reason?: string };
  }
  throw new Error(`No answer in: ${run.out}`);
};

async function call(db: Db, fn: string, request: unknown) {
  const { data, error } = await db.rpc(
    fn as never,
    { p_tenant_id: shop.id, [fn === "save_customer" ? "p_customer" : "p_request"]: request } as never,
  );
  return { data, error };
}

beforeAll(async () => {
  shop = await createTenant("cust-races");
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 120_000);

describe("R1: two saves of one customer take turns at its row", () => {
  it("both from the same form: the first saves, the second waits for the row and is then answered stale, with nothing of it written", async () => {
    const who = await customer("Race Rae");
    const gate = await closedGate();
    const marker = `r1-holder-${tag}`;
    const first = asMember(
      shop.members.staff.id,
      "save_customer",
      { id: who.id, full_name: "Rae, First Save", expected_updated_at: who.updated_at },
      `r1-first-${tag}`,
      gate.wait(marker),
    );
    await holding(marker, first);

    const second = asMember(
      shop.members.manager.id,
      "save_customer",
      { id: who.id, full_name: "Rae, Second Save", notes: "From the second form", expected_updated_at: who.updated_at },
      `r1-second-${tag}`,
    );
    await seenWaitingForLock(`r1-second-${tag}`);
    await stillHolding(marker);
    await gate.open();

    expect(answerOf(await first)).toMatchObject({ ok: true, id: who.id, created: false });
    expect(answerOf(await second)).toEqual({ ok: false, reason: "stale" });
    expect(await rowOf(who.id)).toMatchObject({ full_name: "Rae, First Save", notes: null });
  });

  it("the second with no copy of updated_at: it waits, then saves over the first's name and keeps what the first changed elsewhere", async () => {
    const who = await customer("Race Ron");
    const gate = await closedGate();
    const marker = `r1b-holder-${tag}`;
    const first = asMember(
      shop.members.staff.id,
      "save_customer",
      { id: who.id, full_name: "Ron, First Save", notes: "Kept from the first" },
      `r1b-first-${tag}`,
      gate.wait(marker),
    );
    await holding(marker, first);
    const second = asMember(
      shop.members.owner.id,
      "save_customer",
      { id: who.id, full_name: "Ron, Second Save" },
      `r1b-second-${tag}`,
    );
    await seenWaitingForLock(`r1b-second-${tag}`);
    await gate.open();
    expect(answerOf(await first)).toMatchObject({ ok: true });
    expect(answerOf(await second)).toMatchObject({ ok: true, created: false });
    expect(await rowOf(who.id)).toMatchObject({
      full_name: "Ron, Second Save",
      notes: "Kept from the first",
    });
  });

  it("a save and the flag: the flag waits for the save's row, then an old form is answered stale and a call without one sets the flag on the saved row", async () => {
    const who = await customer("Race Flo");
    const gate = await closedGate();
    const marker = `r1c-holder-${tag}`;
    const saving = asMember(
      shop.members.staff.id,
      "save_customer",
      { id: who.id, tags: ["saved-first"] },
      `r1c-save-${tag}`,
      gate.wait(marker),
    );
    await holding(marker, saving);
    const stale = asMember(
      shop.members.owner.id,
      "set_customer_flag",
      { customer_id: who.id, do_not_rent: true, reason: "From an old form", expected_updated_at: who.updated_at },
      `r1c-stale-${tag}`,
    );
    await seenWaitingForLock(`r1c-stale-${tag}`);
    const fresh = asMember(
      shop.members.manager.id,
      "set_customer_flag",
      { customer_id: who.id, do_not_rent: true, reason: "Rode off without paying" },
      `r1c-fresh-${tag}`,
    );
    await seenWaitingForLock(`r1c-fresh-${tag}`);
    await gate.open();
    expect(answerOf(await saving)).toMatchObject({ ok: true });
    expect(answerOf(await stale)).toEqual({ ok: false, reason: "stale" });
    expect(answerOf(await fresh)).toMatchObject({ ok: true, do_not_rent: true });
    expect(await rowOf(who.id)).toMatchObject({
      tags: ["saved-first"],
      do_not_rent: true,
      do_not_rent_reason: "Rode off without paying",
      do_not_rent_by: shop.members.manager.id,
    });
  });
});

describe("P4: a request that can't be read is refused at once, with the customer's row held by another session", () => {
  it("save_customer() and set_customer_flag(): an id that is not one, 'yes' or 1 for a boolean, an unknown key, a wrong type: each 22023 while the holder still has the row; nothing of them is written", async () => {
    const who = await customer("Held Hal");
    const gate = await closedGate();
    const marker = `p4-holder-${tag}`;
    const holder = asMember(
      shop.members.staff.id,
      "save_customer",
      { id: who.id, notes: "The holder's note" },
      `p4-save-${tag}`,
      gate.wait(marker),
    );
    await holding(marker, holder);

    const db = shop.members.owner.db;
    for (const bad of [
      { id: "not-a-uuid", full_name: "x" },
      { id: who.id, archived: "yes" },
      { id: who.id, archived: 1 },
      { id: who.id, shoe_size: 42 },
      { id: who.id, tags: "vip" },
      { id: who.id, tags: [1] },
      { id: who.id, local_address: 12 },
      { id: who.id, notes: "x", expected_updated_at: "yesterday-ish" },
    ]) {
      const refused = await call(db, "save_customer", bad);
      expect(refused.error?.code, JSON.stringify(bad)).toBe("22023");
      expect(refused.error?.message, JSON.stringify(bad)).toBe("invalid_customer");
    }
    for (const bad of [
      { customer_id: "not-a-uuid", do_not_rent: true, reason: "Why" },
      { customer_id: who.id, do_not_rent: "yes", reason: "Why" },
      { customer_id: who.id, do_not_rent: 1, reason: "Why" },
      { customer_id: who.id, do_not_rent: true, reason: "Why", shoe_size: 42 },
      { customer_id: who.id, do_not_rent: true, reason: 5 },
      { customer_id: who.id, do_not_rent: false, reason: "A reason when clearing" },
      { customer_id: who.id, do_not_rent: true, reason: "Why", expected_updated_at: "yesterday-ish" },
    ]) {
      const refused = await call(db, "set_customer_flag", bad);
      expect(refused.error?.code, JSON.stringify(bad)).toBe("22023");
      expect(refused.error?.message, JSON.stringify(bad)).toBe("invalid_request");
    }
    // No reason: answered, not raised, and still without the row.
    expect(
      (await call(db, "set_customer_flag", { customer_id: who.id, do_not_rent: true })).data,
    ).toEqual({ ok: false, reason: "reason_needed" });
    // A staff member is refused before the row too.
    expect(
      (await call(shop.members.staff.db, "set_customer_flag", { customer_id: who.id, do_not_rent: true, reason: "Why" })).error?.code,
    ).toBe("42501");

    // Every answer above came while the holder was still at its gate.
    await stillHolding(marker);
    await gate.open();
    expect(answerOf(await holder)).toMatchObject({ ok: true });
    expect(await rowOf(who.id)).toMatchObject({
      full_name: "Held Hal",
      notes: "The holder's note",
      tags: [],
      do_not_rent: false,
    });
  });
});
