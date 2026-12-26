import type {
  CashCheck,
  CashOut,
  MoneyOwed,
  SalesRow,
  SalesSummary,
} from "./sales-data";

/**
 * Answers of the report functions for the unit tests, with the plan's own
 * example of 22 December in them. Test data only: no screen imports this
 * (tests/reports-add-nothing.test.ts).
 */
const place = "11111111-1111-4111-8111-111111111111";
const nok = "22222222-2222-4222-8222-222222222222";

export const listRow = (more: Partial<SalesRow> = {}): SalesRow => ({
  payment_id: "33333333-3333-4333-8333-333333333333",
  order_id: "44444444-4444-4444-8444-444444444444",
  order_number: 1042,
  customer_name: "Anna Smith",
  at: "2026-12-23T03:00:00.123456Z",
  day: "2026-12-23",
  location_id: place,
  location_name: "Patong",
  timezone: "Asia/Bangkok",
  entered_day: "2026-12-23",
  line: "payment",
  method: "cash",
  is_sale: true,
  amount: 107000,
  sales: 107000,
  deposits: 0,
  credit_kept: 0,
  tax_withheld: 0,
  vat: 7000,
  before_vat: 100000,
  recorded_by: nok,
  recorded_by_name: "Nok",
  extra_charges: [],
  ...more,
});

export const summary = (more: Partial<SalesSummary> = {}): SalesSummary => ({
  ok: true,
  currency: "THB",
  filters: { location_id: null, method: null, recorded_by: null },
  filtered: false,
  totals: {
    from: "2026-12-22",
    to: "2026-12-22",
    rows: 6,
    sales: 317000,
    vat: 20738,
    before_vat: 296262,
    orders_paid: 4,
    deposits: 180000,
    credit_kept: 0,
    tax_withheld: 0,
  },
  compare: {
    from: "2026-12-21",
    to: "2026-12-21",
    rows: 1,
    sales: 90000,
    vat: 5888,
    before_vat: 84112,
    orders_paid: 1,
    deposits: 0,
    credit_kept: 0,
    tax_withheld: 0,
  },
  change: 227000,
  by_method: [{ method: "cash", received: 227000, refunded: 30000, undone: 0, net: 197000 }],
  kept: { from_deposits: 120000, from_holds: 0 },
  bank: { taken_back: 0, returned: 0, net: 0 },
  deposits: {
    taken: 300000,
    given_back: 0,
    undone: 0,
    returned: 0,
    kept: 120000,
    by_method: [{ method: "cash", taken: 300000, given_back: 0, undone: 0 }],
  },
  by_day: [{ day: "2026-12-22", rows: 6, sales: 317000, vat: 20738 }],
  by_month: [{ month: "2026-12", rows: 6, sales: 317000, vat: 20738 }],
  ...more,
});

/** 22 December of the plan's section 2.1: page 1,970.00, close 2,170.00. */
export const cashCheck = (more: Partial<CashCheck> = {}): CashCheck => ({
  ok: true,
  currency: "THB",
  location_id: place,
  day: "2026-12-22",
  timezone: "Asia/Bangkok",
  today: "2026-12-23",
  ever_closed: true,
  close: {
    id: "55555555-5555-4555-8555-555555555555",
    business_date: "2026-12-22",
    at: "2026-12-22T12:00:00Z",
  },
  sales: { page: 197000, close: 217000, difference: -20000 },
  deposits: { page: 0, close: 0, difference: 0 },
  sentences: [
    {
      kind: "counted_in_other_close",
      money: "sales",
      amount: 70000,
      day: "2026-12-23",
      location_id: place,
      location_name: "Patong",
      close_id: "66666666-6666-4666-8666-666666666666",
      rows: [
        {
          payment_id: "77777777-7777-4777-8777-777777777777",
          order_id: "44444444-4444-4444-8444-444444444444",
          order_number: 1042,
          amount: 70000,
        },
      ],
    },
    {
      kind: "also_from_other_day",
      money: "sales",
      amount: 90000,
      day: "2026-12-21",
      location_id: place,
      location_name: "Patong",
      close_id: null,
      rows: [
        {
          payment_id: "88888888-8888-4888-8888-888888888888",
          order_id: "44444444-4444-4444-8444-444444444444",
          order_number: 1041,
          amount: 90000,
        },
      ],
    },
  ],
  ...more,
});

export const owed = (more: Partial<MoneyOwed> = {}): MoneyOwed => ({
  ok: true,
  currency: "THB",
  as_of: "2026-12-23T07:05:00.123456+00:00",
  totals: { due_now: 57000, due_later: 1100000, credit: 60000, deposits_held: 300000 },
  orders: { due_now: 1, due_later: 1, credit: 1, deposits_held: 1 },
  page: 1,
  page_size: 50,
  total: 1,
  rows: [
    {
      order_id: "44444444-4444-4444-8444-444444444444",
      order_number: 1042,
      status: "returned",
      customer_name: "Anna Smith",
      location_name: "Patong",
      due_now: 57000,
      due_since: "2026-12-20T03:00:00+00:00",
      due_later: 1100000,
      next_due: "2027-01-01T03:00:00+00:00",
      credit: 60000,
      deposits_held: 300000,
    },
  ],
  ...more,
});

export const cashOut = (more: Partial<CashOut> = {}): CashOut => ({
  ok: true,
  currency: "THB",
  total: 149000,
  count: 3,
  by_kind: [
    { kind: "fuel", amount: 24000, count: 1 },
    { kind: "parts", amount: 115050, count: 1 },
    { kind: "supplies", amount: 0, count: 0 },
    { kind: "repair", amount: 0, count: 0 },
    { kind: "delivery", amount: 0, count: 0 },
    { kind: "other", amount: 9950, count: 1 },
  ],
  by_day: [{ day: "2026-12-23", amount: 149000, count: 3 }],
  ...more,
});
