import { describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "@/components/order/history-card";
import { returnedOrder } from "./order-view-fixtures";
import type { ChargeView, OrderView } from "./order-view";
import {
  chargeBikes,
  chargeRequest,
  pressUnitCharge,
  saveUnitCharge,
  stillListed,
  withStaffCharges,
  type StaffChargeRow,
  type UnitChargeTarget,
} from "./staff-charges";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("chargeBikes(): the vehicles a charge can be about", () => {
  const at = (h: number) => `2026-12-21T${String(h).padStart(2, "0")}:00:00.000Z`;
  const unit = (n: number) => ({ id: id(n), plate: `P-${n}`, label: null });
  const rental = (r: string, out: number, back: number | null) => ({
    id: r,
    pickedUpAt: at(out),
    returnedAt: back === null ? null : at(back),
  });

  it("one that is out: since the pickup; one that came back: from and to", () => {
    expect(
      chargeBikes(
        [
          { id: id(22), rental_id: "b", state: "returned", swapped_at: null, unit: unit(2), name: "Two" },
          { id: id(11), rental_id: "a", state: "out", swapped_at: null, unit: unit(1), name: "One" },
        ],
        [rental("a", 9, null), rental("b", 8, 12)],
      ),
    ).toEqual([
      { unitId: id(2), handoverId: id(22), plate: "P-2", name: "Two", from: at(8), to: at(12) },
      { unitId: id(1), handoverId: id(11), plate: "P-1", name: "One", from: at(9), to: null },
    ]);
  });

  it("after two swaps all three, each with its own time, whatever the order they were read in", () => {
    expect(
      chargeBikes(
        [
          { id: id(13), rental_id: "a", state: "out", swapped_at: null, unit: unit(3), name: "C" },
          { id: id(12), rental_id: "a", state: "returned", swapped_at: at(12), unit: unit(2), name: "B" },
          { id: id(11), rental_id: "a", state: "returned", swapped_at: at(10), unit: unit(1), name: "A" },
        ],
        [rental("a", 8, null)],
      ).map((b) => [b.plate, b.from, b.to]),
    ).toEqual([
      ["P-1", at(8), at(10)],
      ["P-2", at(10), at(12)],
      ["P-3", at(12), null],
    ]);
  });

  it("one vehicle on two rentals is listed once: the one out, else the one that came back last", () => {
    const twice = (second: string) => [
      { id: id(11), rental_id: "a", state: "returned", swapped_at: null, unit: unit(1), name: "A" },
      { id: id(21), rental_id: "b", state: second, swapped_at: null, unit: unit(1), name: "A" },
    ];
    for (const rentals of [
      [rental("a", 8, 9), rental("b", 10, 11)],
      [rental("b", 10, 11), rental("a", 8, 9)],
    ])
      expect(chargeBikes(twice("returned"), rentals).map((b) => [b.from, b.to])).toEqual([
        [at(10), at(11)],
      ]);
    expect(
      chargeBikes(twice("out"), [rental("b", 10, null), rental("a", 8, 9)]).map((b) => b.to),
    ).toEqual([null]);
  });

  it("one vehicle on two rentals, the first's return undone and made again: still the one that went out last, as the database has it", () => {
    const read = (first: string, second: string) => [
      { id: id(11), rental_id: "a", state: first, swapped_at: null, unit: unit(1), name: "A" },
      { id: id(21), rental_id: "b", state: second, swapped_at: null, unit: unit(1), name: "A" },
    ];
    for (const swap of [false, true]) {
      const order = <T,>(all: T[]) => (swap ? all.reverse() : all);
      expect(
        chargeBikes(read("returned", "returned"), order([rental("a", 8, 12), rental("b", 10, 11)])).map(
          (b) => [b.from, b.to],
        ),
      ).toEqual([[at(10), at(11)]]);
      expect(
        chargeBikes(read("out", "out"), order([rental("a", 8, null), rental("b", 10, null)])).map(
          (b) => [b.from, b.to],
        ),
      ).toEqual([[at(10), null]]);
    }
  });

  it("one vehicle on two rentals, a microsecond apart: the later; the same instant: the lower id, whatever the order they were read in", () => {
    const read = [
      { id: id(12), rental_id: "a", state: "out", swapped_at: null, unit: unit(1), name: "A" },
      { id: id(11), rental_id: "b", state: "out", swapped_at: null, unit: unit(1), name: "A" },
    ];
    const went = (a: string, b: string) => [
      { id: "a", pickedUpAt: `2026-12-21T09:00:00${a}+00:00`, returnedAt: null },
      { id: "b", pickedUpAt: `2026-12-21T09:00:00${b}+00:00`, returnedAt: null },
    ];
    for (const [a, b, wins] of [
      [".123456", ".123455", 12],
      [".12345", ".123451", 11],
      [".123456", ".123456", 11],
      ["", "", 11],
    ] as const)
      for (const rentals of [went(a, b), went(a, b).reverse()])
        expect(chargeBikes(read, rentals).map((x) => x.handoverId), a + b).toEqual([id(wins)]);
  });

  describe("a pickup undone and made again", () => {
    const swappedAway = { id: id(11), rental_id: "a", state: "returned", swapped_at: at(10), unit: unit(1), name: "A" };
    const later = { id: id(21), rental_id: "b", state: "returned", swapped_at: null, unit: unit(1), name: "A" };
    const listed = (...of: Parameters<typeof chargeBikes>) =>
      chargeBikes(...of).map((b) => [b.handoverId, b.from, b.to]);

    it.each([
      ["undone", null],
      ["made again", at(15)],
    ])("%s: a vehicle that was swapped away counts by its swap", (_, pickedUpAt) => {
      const a = { id: "a", pickedUpAt, returnedAt: null };
      for (const rentals of [[a, rental("b", 12, 13)], [rental("b", 12, 13), a]])
        expect(listed([swappedAway, later], rentals)).toEqual([[id(21), at(12), at(13)]]);
      // Alone it is still listed, with no start later than its end.
      expect(listed([swappedAway], [a])).toEqual([[id(11), null, at(10)]]);
    });

    it("the rental's last vehicle counts by the later of the last swap and the pickup, and that is its start", () => {
      const last = { id: id(12), rental_id: "a", state: "returned", swapped_at: null, unit: unit(2), name: "B" };
      const other = { ...later, unit: unit(2) };
      expect(
        listed(
          [swappedAway, last, other],
          [{ id: "a", pickedUpAt: at(15), returnedAt: at(16) }, rental("b", 12, 13)],
        ),
      ).toEqual([
        [id(11), null, at(10)],
        [id(12), at(15), at(16)],
      ]);
      // Picked up before the swap, as usual: the swap.
      expect(
        listed([swappedAway, last], [{ id: "a", pickedUpAt: at(8), returnedAt: at(16) }]),
      ).toEqual([
        [id(11), at(8), at(10)],
        [id(12), at(10), at(16)],
      ]);
    });
  });

  it("neither plate nor label: its place under Lines tells it from another of its model", () => {
    const bare = (n: number) => ({ id: id(n), plate: null, label: null });
    expect(
      chargeBikes(
        [
          { id: id(11), rental_id: "a", state: "out", swapped_at: null, unit: bare(1), name: "A" },
          { id: id(22), rental_id: "b", state: "out", swapped_at: null, unit: bare(2), name: "A" },
        ],
        [rental("a", 9, null), rental("b", 9, null)],
      ).map((b) => [b.unitId, b.plate, b.line]),
    ).toEqual([
      [id(1), null, 1],
      [id(2), null, 2],
    ]);
  });

  it("the chosen vehicle left the list while the sheet was open: nothing is chosen any more", () => {
    const listed = [{ unitId: id(1), handoverId: id(11), plate: "P-1", name: "A", from: at(8), to: null }];
    expect(stillListed(listed, id(1))).toBe(id(1));
    expect(stillListed(listed, id(2))).toBeNull();
    expect(stillListed([], id(1))).toBeNull();
    expect(stillListed(listed, null)).toBeNull();
  });

  it("no unit, no choice; a vehicle with no plate goes by its label", () => {
    expect(
      chargeBikes(
        [
          { id: id(10), rental_id: "a", state: "out", swapped_at: null, unit: null, name: "A" },
          {
            id: id(14),
            rental_id: "a",
            state: "out",
            swapped_at: null,
            unit: { id: id(4), plate: null, label: "Blue one" },
            name: "A",
          },
        ],
        [rental("a", 8, null)],
      ).map((b) => b.plate),
    ).toEqual(["Blue one"]);
  });
});

describe("withStaffCharges(): what was typed, beside each charge", () => {
  const charge = (n: number, status: ChargeView["status"]): ChargeView => ({
    id: id(n),
    kind: "staff_charge",
    name: { kind: "staff_charge" },
    dueAt: "2026-12-21T09:00:00Z",
    total: 80_000,
    status,
  });
  const row = (n: number, more: Partial<StaffChargeRow> = {}): StaffChargeRow => ({
    charge_id: id(n),
    reason: "damage",
    note: "Left mirror",
    created_at: "2026-12-21T09:00:00Z",
    voided_at: null,
    void_reason: null,
    plate: "P-1",
    has_money: false,
    ...more,
  });
  const event = (name: string, n: number, by: string | null): HistoryEntry => ({
    at: "2026-12-21T09:00:00Z",
    event: name,
    by,
    detail: { charge_id: id(n), reason: "damage", amount: 80_000 },
  });
  const due = { kind: "due", dueAt: "2026-12-21T09:00:00Z", when: "today", left: null } as const;
  const order: OrderView = {
    ...returnedOrder,
    charges: [...returnedOrder.charges, charge(1, due), charge(2, { kind: "void" })],
  };

  it("the reason, plate, note and who added it (from History, by the charge); the rest of the order is as it was", () => {
    const got = withStaffCharges(
      order,
      [row(1), row(2, { has_money: true, voided_at: "2026-12-21T10:00:00Z", void_reason: "Typed twice" })],
      [
        event("add_staff_charge", 2, "Ploy"),
        event("add_staff_charge", 1, "Korn"),
        event("void_staff_charge", 2, null),
      ],
    );
    expect(got.charges.slice(0, -2)).toEqual(order.charges.slice(0, -2));
    expect(got.charges.at(-2)).toEqual({
      ...order.charges.at(-2),
      staff: {
        reason: "damage",
        note: "Left mirror",
        plate: "P-1",
        by: "Korn",
        at: "2026-12-21T09:00:00Z",
        hasMoney: false,
        removed: null,
      },
    });
    // Somebody with no name: "", said as "No name yet".
    expect(got.charges.at(-1)?.staff).toMatchObject({
      by: "Ploy",
      hasMoney: true,
      removed: { by: "", why: "Typed twice" },
    });
  });

  it("whether it counts is the charge's status alone: void with a canceled order is not 'removed'; open is never 'removed'", () => {
    const got = withStaffCharges(
      order,
      [row(1, { voided_at: "2026-12-21T10:00:00Z", void_reason: "x" }), row(2)],
      [],
    );
    expect(got.charges.slice(-2).map((c) => [c.status.kind, c.staff?.removed])).toEqual([
      ["due", null],
      ["void", null],
    ]);
  });
});

describe("chargeRequest(): what is sent", () => {
  const typed = {
    unitId: id(1),
    reason: "fuel" as const,
    amount: 5_000,
    note: null,
    idempotencyKey: id(2),
  };
  it("the function's own keys, and nothing the browser adds", () => {
    expect(chargeRequest({ ...typed, tax: 7 } as never)).toEqual({
      unit_id: id(1),
      reason: "fuel",
      amount: 5_000,
      note: null,
      idempotency_key: id(2),
    });
  });
  it.each([
    ["no vehicle", { unitId: "" }],
    ["an unknown reason", { reason: "tip" }],
    ["zero", { amount: 0 }],
    ["below zero", { amount: -1 }],
    ["part of a satang", { amount: 1.5 }],
    ["text for an amount", { amount: "5000" }],
    ["a note too long", { note: "x".repeat(501) }],
    ["no key", { idempotencyKey: "" }],
  ])("%s: nothing is sent", (_, wrong) => {
    expect(chargeRequest({ ...typed, ...wrong } as never)).toBeNull();
  });
});

describe("saveUnitCharge(): one press of the mechanic's Save", () => {
  const next: UnitChargeTarget = {
    ok: true,
    state: "out",
    since: "2026-12-23T09:00:00Z",
    handover_id: id(9),
  };
  const refusedWith = (reason: string) => ({
    ok: false as const,
    refusal: { ok: false as const, reason },
  });

  it("the vehicle changed hands: the new hand-over is read, and nothing is sent again by itself", async () => {
    const save = vi.fn(async () => refusedWith("handover_changed"));
    const read = vi.fn(async () => next);
    expect(await saveUnitCharge(save, read)).toEqual({
      answer: refusedWith("handover_changed"),
      target: next,
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each(["no_answer", "try_again", "note_needed", "ask_owner_or_manager"])(
    "%s: the hand-over shown stays",
    async (reason) => {
      const read = vi.fn(async () => next);
      expect(await saveUnitCharge(async () => refusedWith(reason), read)).toEqual({
        answer: refusedWith(reason),
      });
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("saved: nothing more is read", async () => {
    const read = vi.fn(async () => next);
    expect(await saveUnitCharge(async () => ({ ok: true as const }), read)).toEqual({
      answer: { ok: true },
    });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("pressUnitCharge(): the press after the vehicle changed hands", () => {
  const typed = {
    unitId: id(1),
    reason: "damage" as const,
    amount: 80_000,
    note: "Left mirror",
    idempotencyKey: id(2),
  };
  const shown = (n: number) => ({
    ok: true as const,
    state: "out" as const,
    since: "2026-12-23T09:00:00Z",
    handover_id: id(n),
  });

  it("sends the new hand-over's id with what was typed, and only when pressed", async () => {
    const save = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, refusal: { ok: false, reason: "handover_changed" } })
      .mockResolvedValueOnce({ ok: true });
    const read = vi.fn(async () => shown(9));
    const first = await pressUnitCharge(shown(8), typed, save, read);
    expect(first.target).toEqual(shown(9));
    expect(save).toHaveBeenCalledTimes(1);
    if (!first.target.ok) throw new Error("no hand-over");
    const second = await pressUnitCharge(first.target, typed, save, read);
    expect(second.answer).toEqual({ ok: true });
    expect(save.mock.calls).toEqual([
      [typed, id(8)],
      [typed, id(9)],
    ]);
  });
});
