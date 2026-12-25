/** What the Papers page keeps of papers_list(). NOT the database: papers-screens.test.ts. */
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { papersPage } = await import("./papers-data");

const orders = { select: () => orders, eq: () => orders, in: async () => ({ data: [{ id: "o1", number: 12 }], error: null }) };
const look = {
  payment_id: "p1", order_id: "o1", order_code: "ABC", amount: 50_000, currency: "THB",
  received_at: "2026-12-24T03:00:00Z", document_id: "d1", code: "CN-2026-00001",
};
const db = (more: object) =>
  ({
    from: () => orders,
    rpc: async () => ({ data: { ok: true, on: true, documents: [], next: null, missing: [], ...more }, error: null }),
  }) as never;

it("refunds for a look come along, with their order's number and their paper, if it is made", async () => {
  const read = await papersPage(db({ look: [look, { ...look, payment_id: "p2", document_id: null, code: null }] }), "t", {});
  const row = { orderId: "o1", orderNumber: 12, amount: 50_000, currency: "THB", at: "2026-12-24T03:00:00Z" };
  expect(read).toMatchObject({
    kind: "ready",
    data: {
      look: [
        { ...row, paymentId: "p1", paper: { id: "d1", code: "CN-2026-00001" } },
        { ...row, paymentId: "p2", paper: null },
      ],
    },
  });
});

it("an answer without them is no whole answer", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await papersPage(db({}), "t", {})).toEqual({ kind: "failed" });
});
