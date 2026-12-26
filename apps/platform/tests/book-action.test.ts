/** "Book" on the shop's page: its emails are started after a booking, and never change its answer. */
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ book: vi.fn(), soon: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@mango/booking/booking-page", () => ({ bookFromPage: mocks.book }));
vi.mock("@mango/booking/page-pay", () => ({}));
vi.mock("@/lib/booking-page-pay", () => ({ bookingPageDeps: () => ({}) }));
vi.mock("@/lib/booking-page-form", () => ({ readRequest: (r: unknown) => r, readDetails: () => ({ ok: true, details: {} }) }));
vi.mock("@/lib/outbox/soon", () => ({ sendSoon: mocks.soon }));

import { bookAction } from "@/app/book/[shop]/actions";

beforeEach(() => void vi.clearAllMocks());

it("booked: one run is started, and the answer is the booking's", async () => {
  mocks.book.mockResolvedValue({ ok: true, code: "K7M2PQ" });
  expect(await bookAction({} as never)).toEqual({ ok: true, code: "K7M2PQ" });
  expect(mocks.soon).toHaveBeenCalledTimes(1);
});
it("not booked: none", async () => {
  mocks.book.mockResolvedValue({ ok: false, reason: "taken" });
  await bookAction({} as never);
  expect(mocks.soon).not.toHaveBeenCalled();
});
it("held, and still to be paid: none yet, the payment starts it", async () => {
  mocks.book.mockResolvedValue({ ok: true, pay: "https://pay.example/1" });
  await bookAction({} as never);
  mocks.book.mockResolvedValue({ ok: true, look: "key" });
  await bookAction({} as never);
  expect(mocks.soon).not.toHaveBeenCalled();
});
