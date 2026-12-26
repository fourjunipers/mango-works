import { DEFAULT_RULES } from "@mango/core/rental-days";
/**
 * Sample orders for the order page's components (lib/order-view.ts), for
 * their tests and for looking at them before stage 9 connects real data.
 * Made-up people and plates. A Thai shop (THB, Asia/Bangkok, VAT 7%
 * included) because the prototype is one; nothing in the components assumes
 * it. Every figure is filled in by hand, as a read would give it: the
 * components add nothing up.
 */
import type {
  CustomerView,
  DepositView,
  LineView,
  OrderView,
  OtherOrderView,
} from "./order-view";

/** The shop's clock for every fixture: 26 Nov 2026, 10:00 in Bangkok. */
export const FIXTURE_NOW = new Date("2026-11-26T03:00:00Z");

const TZ = "Asia/Bangkok";

/** A Bangkok wall-clock time ("2026-11-26 10:00") as an ISO instant (UTC+7, no DST). */
function bkk(local: string): string {
  const [date, time] = local.split(" ");
  return new Date(`${date}T${time}:00+07:00`).toISOString();
}

/**
 * What is open on each charge, as the read gives it (lib/order-view-read.ts):
 * the oldest first, each waiting for the first pickup of its own bikes.
 */
export function duesFrom({ charges, rentals }: Pick<OrderView, "charges" | "rentals">) {
  const live = rentals.filter((r) => r.stage !== "canceled");
  return charges
    .filter((c) => c.status.kind !== "void" && c.total > 0)
    .map((c) => {
      const own = live.filter((r) => r.lines.some((l) => l.chargeId === c.id));
      const bikes = own.length > 0 ? own : live;
      const waits = bikes.every((r) => r.stage !== "out" && r.stage !== "returned");
      return {
        chargeId: c.id,
        at: c.dueAt,
        open: c.status.kind === "due" ? (c.status.left ?? c.total) : 0,
        total: c.total,
        pickupAt: waits ? (bikes.map((r) => r.pickupAt).sort()[0] ?? null) : null,
      };
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const line = (l: Partial<LineView> & Pick<LineView, "id" | "chargeId">) =>
  ({
    kind: "extra",
    name: null,
    period: null,
    otherVehicle: null,
    quantity: 1,
    amount: 0,
    listPrice: null,
    overrideReason: null,
    void: false,
    closedAt: null,
    reversal: false,
    ...l,
  }) satisfies LineView;

const customers = {
  lukas: {
    id: "cus-lukas",
    name: "Lukas Weber",
    phone: "+49 151 2345 6789",
    email: "lukas.w@example.com",
    countryCode: "DE",
    earlierOrders: 3,
    note: null,
    depositWaived: false,
  },
  priya: {
    id: "cus-priya",
    name: "Priya Nair",
    phone: "+91 98765 43210",
    email: "priya.n@example.com",
    countryCode: "IN",
    earlierOrders: 1,
    note: "Long stay, pays cash at the shop",
    depositWaived: false,
  },
  tom: {
    id: "cus-tom",
    name: "Tom Hughes",
    phone: "+44 7700 900123",
    email: null,
    countryCode: "GB",
    earlierOrders: 0,
    note: null,
    depositWaived: false,
  },
  sara: {
    id: "cus-sara",
    name: "Sara Lindqvist",
    phone: "+46 70 123 45 67",
    email: "sara.l@example.com",
    countryCode: "SE",
    earlierOrders: 2,
    note: null,
    depositWaived: false,
  },
  mei: {
    id: "cus-mei",
    name: "Mei Tanaka",
    phone: "+81 90 1234 5678",
    email: "mei.t@example.com",
    countryCode: "JP",
    earlierOrders: 0,
    note: null,
    depositWaived: false,
  },
} satisfies Record<string, CustomerView>;

const noCancel = {
  cancel: null,
  returnLocationName: null,
  chargeRules: DEFAULT_RULES,
};

// ------------------------------------------------------------ 1. reserved

/** #1050: one scooter and a helmet, reserved for the 28th, paid by transfer. */
export const reservedOrder: OrderView = {
  ...noCancel,
  id: "ord-1050",
  number: 1050,
  code: "K7QX4M",
  status: "reserved",
  stageCounts: { out: 0, reserved: 1, returned: 0 },
  channel: "walk_in",
  currency: "THB",
  timeZone: TZ,
  locationName: "Shop 1 · Old Town",
  createdAt: bkk("2026-11-24 14:10"),
  createdBy: "Ploy",
  firstPickupAt: bkk("2026-11-28 09:00"),
  lastReturnAt: bkk("2026-12-05 09:00"),
  holdExpiresAt: null,
  moneyAfterHoldAt: null,
  depositSum: null,
  customer: customers.lukas,
  rentals: [
    {
      id: "ren-1050-1",
      productId: "prd-click",
      productName: "Honda Click 125i",
      plate: "1กข 4822",
      stage: "reserved",
      overdue: false,
      atRisk: false,
      shortage: false,
      pickupAt: bkk("2026-11-28 09:00"),
      returnAt: bkk("2026-12-05 09:00"),
      pickedUpAt: null,
      returnedAt: null,
      days: 7,
      total: 130000,
      lines: [
        line({
          id: "lin-1050-1",
          chargeId: "chg-1050-1",
          kind: "period",
          period: {
            n: null,
            startsAt: bkk("2026-11-28 09:00"),
            endsAt: bkk("2026-12-05 09:00"),
          },
          amount: 100000,
        }),
        line({
          id: "lin-1050-2",
          chargeId: "chg-1050-1",
          name: "Second helmet",
          amount: 30000,
        }),
      ],
      actions: [
        { action: "pick_up" },
        { action: "change_dates" },
      ],
    },
  ],
  looseLines: [],
  charges: [
    {
      id: "chg-1050-1",
      kind: "booking",
      name: { kind: "booking" },
      dueAt: bkk("2026-11-24 14:10"),
      total: 130000,
      status: { kind: "paid", at: bkk("2026-11-24 14:15"), fromCredit: false },
    },
  ],
  totals: {
    listTotal: null,
    priceChanges: null,
    coupon: null,
    credits: null,
    total: 130000,
    net: 121495,
    vat: [{ rateBp: 700, amount: 8505 }],
    taxInclusive: true,
    deposit: 300000,
  },
  payments: {
    paid: 130000,
    credit: 0,
    balance: 0,
    dues: [],
    entries: [
      {
        id: "pay-1050-1",
        kind: "payment",
        method: "transfer",
        amount: 130000,
        receivedAt: bkk("2026-11-24 14:15"),
        recordedBy: "Ploy",
        vat: 8505,
      },
    ],
  },
  deposits: [
    {
      rentalId: "ren-1050-1",
      productName: "Honda Click 125i",
      plate: "1กข 4822",
      rentalStage: "reserved",
      amount: 300000,
      mode: null,
      events: [],
      topUp: null,
      longRental: false,
      toHandBack: 0,
    },
  ],
  main: { action: "pick_up", rentalId: "ren-1050-1", productName: null },
  more: [
    { action: "take_payment" },
    { action: "add_products" },
    { action: "cancel_order" },
  ],
  notes: null,
};

// ------------------------------------------------------------ 2. a three-month rental, picked up

const pcxDeposit: DepositView = {
  rentalId: "ren-1031-1",
  productName: "Honda PCX 160",
  plate: "3คง 7710",
  rentalStage: "out",
  amount: 500000,
  mode: "charge",
  events: [{ type: "charged", at: bkk("2026-10-26 10:05"), amount: 500000 }],
  topUp: null,
  longRental: true,
  toHandBack: 0,
};

const month = (n: number, start: string, end: string, chargeId: string) => [
  line({
    id: `lin-1031-m${n}`,
    chargeId,
    kind: "period",
    period: { n, startsAt: bkk(start), endsAt: bkk(end) },
    amount: 350000,
  }),
  line({
    id: `lin-1031-h${n}`,
    chargeId,
    name: "Second helmet",
    amount: 30000,
  }),
];

/**
 * #1031: a three-month PCX rental, out since 26 Oct. Month 1 paid, month 2
 * due today, month 3 due on 26 Dec. The deposit was charged once, at pickup;
 * no month asks for it again.
 */
export const longRentalOrder: OrderView = {
  ...noCancel,
  id: "ord-1031",
  number: 1031,
  code: "P3HWT9",
  status: "picked_up",
  stageCounts: { out: 1, reserved: 0, returned: 0 },
  channel: "walk_in",
  currency: "THB",
  timeZone: TZ,
  locationName: "Shop 2 · Beach Road",
  createdAt: bkk("2026-10-26 09:40"),
  createdBy: "Ploy",
  firstPickupAt: bkk("2026-10-26 10:00"),
  lastReturnAt: bkk("2027-01-26 10:00"),
  holdExpiresAt: null,
  moneyAfterHoldAt: null,
  depositSum: null,
  customer: customers.priya,
  rentals: [
    {
      id: "ren-1031-1",
      productId: "prd-pcx",
      productName: "Honda PCX 160",
      plate: "3คง 7710",
      stage: "out",
      overdue: false,
      atRisk: false,
      shortage: false,
      pickupAt: bkk("2026-10-26 10:00"),
      returnAt: bkk("2027-01-26 10:00"),
      pickedUpAt: bkk("2026-10-26 10:05"),
      returnedAt: null,
      days: 92,
      total: 1140000,
      lines: [
        ...month(1, "2026-10-26 10:00", "2026-11-26 10:00", "chg-1031-1"),
        ...month(2, "2026-11-26 10:00", "2026-12-26 10:00", "chg-1031-2"),
        ...month(3, "2026-12-26 10:00", "2027-01-26 10:00", "chg-1031-3"),
      ],
      actions: [{ action: "return" }, { action: "extend" }, { action: "swap" }],
    },
  ],
  looseLines: [],
  charges: [
    {
      id: "chg-1031-1",
      kind: "booking",
      name: { kind: "month", n: 1 },
      dueAt: bkk("2026-10-26 10:00"),
      total: 380000,
      status: { kind: "paid", at: bkk("2026-10-26 10:05"), fromCredit: false },
    },
    {
      id: "chg-1031-2",
      kind: "period",
      name: { kind: "month", n: 2 },
      dueAt: bkk("2026-11-26 10:00"),
      total: 380000,
      status: {
        kind: "due",
        dueAt: bkk("2026-11-26 10:00"),
        when: "today",
        left: null,
      },
    },
    {
      id: "chg-1031-3",
      kind: "period",
      name: { kind: "month", n: 3 },
      dueAt: bkk("2026-12-26 10:00"),
      total: 380000,
      status: {
        kind: "due",
        dueAt: bkk("2026-12-26 10:00"),
        when: "future",
        left: null,
      },
    },
  ],
  totals: {
    listTotal: null,
    priceChanges: null,
    coupon: null,
    credits: null,
    total: 1140000,
    net: 1065421,
    vat: [{ rateBp: 700, amount: 74579 }],
    taxInclusive: true,
    deposit: 500000,
  },
  payments: {
    paid: 380000,
    credit: 0,
    balance: 760000,
    dues: [
      { chargeId: "chg-1031-2", at: "2026-11-20T03:00:00Z", open: 380000, total: 380000, pickupAt: null },
      { chargeId: "chg-1031-3", at: "2099-01-01T03:00:00Z", open: 380000, total: 380000, pickupAt: null },
    ],
    entries: [
      {
        id: "pay-1031-1",
        kind: "payment",
        method: "cash",
        amount: 380000,
        receivedAt: bkk("2026-10-26 10:05"),
        recordedBy: "Ploy",
        vat: 24860,
      },
    ],
  },
  deposits: [pcxDeposit],
  main: { action: "return", rentalId: "ren-1031-1", productName: null },
  more: [
    { action: "take_payment" },
    { action: "add_products" },
    { action: "cancel_order", disabledReason: "vehicle_out" },
  ],
  notes: "Renews monthly.",
};

// ------------------------------------------------------------ 3. returned: deposits released, partly kept, expired

/**
 * #1038: three vehicles, all back. The Click's card hold was released; the
 * Scoopy's cash deposit was partly kept for a scratched panel (kept ฿800,
 * refunded ฿1,200), which paid the damage charge; the NMAX's card hold ran
 * out a day before the bike came back.
 */
export const returnedOrder: OrderView = {
  ...noCancel,
  id: "ord-1038",
  number: 1038,
  code: "B9RFZ2",
  status: "returned",
  stageCounts: { out: 0, reserved: 0, returned: 3 },
  channel: "phone",
  currency: "THB",
  timeZone: TZ,
  locationName: "Shop 1 · Old Town",
  createdAt: bkk("2026-11-17 18:20"),
  createdBy: "Nok",
  firstPickupAt: bkk("2026-11-18 10:00"),
  lastReturnAt: bkk("2026-11-25 12:00"),
  holdExpiresAt: null,
  moneyAfterHoldAt: null,
  depositSum: null,
  customer: customers.tom,
  rentals: [
    {
      id: "ren-1038-1",
      productId: "prd-click",
      productName: "Honda Click 125i",
      plate: "1กข 4821",
      stage: "returned",
      overdue: false,
      atRisk: false,
      shortage: false,
      pickupAt: bkk("2026-11-18 10:00"),
      returnAt: bkk("2026-11-21 10:00"),
      pickedUpAt: bkk("2026-11-18 10:10"),
      returnedAt: bkk("2026-11-21 09:40"),
      days: 3,
      total: 60000,
      lines: [
        line({
          id: "lin-1038-1",
          chargeId: "chg-1038-1",
          kind: "period",
          period: {
            n: null,
            startsAt: bkk("2026-11-18 10:00"),
            endsAt: bkk("2026-11-21 10:00"),
          },
          amount: 60000,
        }),
      ],
      actions: [],
    },
    {
      id: "ren-1038-2",
      productId: "prd-scoopy",
      productName: "Honda Scoopy",
      plate: "2กค 3317",
      stage: "returned",
      overdue: false,
      atRisk: false,
      shortage: false,
      pickupAt: bkk("2026-11-18 10:00"),
      returnAt: bkk("2026-11-21 10:00"),
      pickedUpAt: bkk("2026-11-18 10:10"),
      returnedAt: bkk("2026-11-21 09:45"),
      days: 3,
      total: 130000,
      lines: [
        line({
          id: "lin-1038-2",
          chargeId: "chg-1038-1",
          kind: "period",
          period: {
            n: null,
            startsAt: bkk("2026-11-18 10:00"),
            endsAt: bkk("2026-11-21 10:00"),
          },
          amount: 50000,
        }),
        line({
          id: "lin-1038-3",
          chargeId: "chg-1038-2",
          kind: "manual",
          name: "Scratched side panel",
          amount: 80000,
        }),
      ],
      actions: [],
    },
    {
      id: "ren-1038-3",
      productId: "prd-nmax",
      productName: "Yamaha NMAX 155",
      plate: "2ขค 1093",
      stage: "returned",
      overdue: false,
      atRisk: false,
      shortage: false,
      pickupAt: bkk("2026-11-18 10:00"),
      returnAt: bkk("2026-11-25 12:00"),
      pickedUpAt: bkk("2026-11-18 10:10"),
      returnedAt: bkk("2026-11-25 11:50"),
      days: 7,
      total: 120000,
      lines: [
        line({
          id: "lin-1038-4",
          chargeId: "chg-1038-1",
          kind: "period",
          period: {
            n: null,
            startsAt: bkk("2026-11-18 10:00"),
            endsAt: bkk("2026-11-25 12:00"),
          },
          amount: 120000,
        }),
      ],
      actions: [],
    },
  ],
  looseLines: [],
  charges: [
    {
      id: "chg-1038-1",
      kind: "booking",
      name: { kind: "booking" },
      dueAt: bkk("2026-11-17 18:20"),
      total: 230000,
      status: { kind: "paid", at: bkk("2026-11-18 10:05"), fromCredit: false },
    },
    {
      id: "chg-1038-2",
      kind: "addition",
      name: { kind: "addition" },
      dueAt: bkk("2026-11-21 09:50"),
      total: 80000,
      status: { kind: "paid", at: bkk("2026-11-21 09:50"), fromCredit: false },
    },
  ],
  totals: {
    listTotal: null,
    priceChanges: null,
    coupon: null,
    credits: null,
    total: 310000,
    net: 289720,
    vat: [{ rateBp: 700, amount: 20280 }],
    taxInclusive: true,
    deposit: 800000,
  },
  payments: {
    paid: 310000,
    credit: 0,
    balance: 0,
    dues: [],
    entries: [
      {
        id: "pay-1038-1",
        kind: "payment",
        method: "cash",
        amount: 230000,
        receivedAt: bkk("2026-11-18 10:05"),
        recordedBy: "Nok",
        vat: 15047,
      },
      {
        id: "pay-1038-2",
        kind: "payment",
        method: "deposit",
        amount: 80000,
        receivedAt: bkk("2026-11-21 09:50"),
        recordedBy: "Nok",
        vat: 5234,
      },
    ],
  },
  deposits: [
    {
      rentalId: "ren-1038-1",
      productName: "Honda Click 125i",
      plate: "1กข 4821",
      rentalStage: "returned",
      amount: 300000,
      mode: "hold",
      events: [
        { type: "held", at: bkk("2026-11-18 10:10"), amount: 300000 },
        { type: "released", at: bkk("2026-11-21 09:45"), amount: 300000 },
      ],
      topUp: null,
      longRental: false,
      toHandBack: 0,
    },
    {
      rentalId: "ren-1038-2",
      productName: "Honda Scoopy",
      plate: "2กค 3317",
      rentalStage: "returned",
      amount: 200000,
      mode: "charge",
      events: [
        { type: "charged", at: bkk("2026-11-18 10:10"), amount: 200000 },
        { type: "kept", at: bkk("2026-11-21 09:50"), amount: 80000 },
        { type: "refunded", at: bkk("2026-11-21 09:50"), amount: 120000 },
      ],
      topUp: null,
      longRental: false,
      toHandBack: 0,
    },
    {
      rentalId: "ren-1038-3",
      productName: "Yamaha NMAX 155",
      plate: "2ขค 1093",
      rentalStage: "returned",
      amount: 300000,
      mode: "hold",
      events: [
        { type: "held", at: bkk("2026-11-18 10:10"), amount: 300000 },
        { type: "expired", at: bkk("2026-11-25 10:10"), amount: 300000 },
      ],
      topUp: null,
      longRental: false,
      toHandBack: 0,
    },
  ],
  main: { action: "archive", rentalId: null, productName: null },
  more: [],
  notes: null,
};

// ------------------------------------------------------------ 4. canceled with credit

/** #1044: canceled by the customer before pickup; the ฿600 paid stays as credit. */
export const canceledOrder: OrderView = {
  id: "ord-1044",
  number: 1044,
  code: "W2DNC8",
  status: "canceled",
  stageCounts: { out: 0, reserved: 0, returned: 0 },
  channel: "walk_in",
  currency: "THB",
  timeZone: TZ,
  locationName: "Shop 1 · Old Town",
  returnLocationName: null,
  createdAt: bkk("2026-11-20 15:50"),
  createdBy: "Ploy",
  firstPickupAt: bkk("2026-12-01 09:00"),
  lastReturnAt: bkk("2026-12-04 09:00"),
  holdExpiresAt: null,
  moneyAfterHoldAt: null,
  depositSum: null,
  customer: customers.sara,
  rentals: [
    {
      id: "ren-1044-1",
      productId: "prd-scoopy",
      productName: "Honda Scoopy",
      plate: "2กค 3318",
      stage: "canceled",
      overdue: false,
      atRisk: false,
      shortage: false,
      pickupAt: bkk("2026-12-01 09:00"),
      returnAt: bkk("2026-12-04 09:00"),
      pickedUpAt: null,
      returnedAt: null,
      days: 3,
      total: 0,
      lines: [
        line({
          id: "lin-1044-1",
          chargeId: "chg-1044-1",
          kind: "period",
          period: {
            n: null,
            startsAt: bkk("2026-12-01 09:00"),
            endsAt: bkk("2026-12-04 09:00"),
          },
          amount: 50000,
          void: true,
        }),
        line({
          id: "lin-1044-2",
          chargeId: "chg-1044-1",
          name: "Second helmet",
          amount: 10000,
          void: true,
        }),
      ],
      actions: [],
    },
  ],
  looseLines: [],
  charges: [
    {
      id: "chg-1044-1",
      kind: "booking",
      name: { kind: "booking" },
      dueAt: bkk("2026-11-20 15:50"),
      total: 60000,
      status: { kind: "void" },
    },
  ],
  totals: {
    listTotal: null,
    priceChanges: null,
    coupon: null,
    credits: null,
    total: 0,
    net: 0,
    vat: [{ rateBp: 700, amount: 0 }],
    taxInclusive: true,
    deposit: 0,
  },
  payments: {
    paid: 60000,
    credit: 60000,
    balance: -60000,
    dues: [],
    entries: [
      {
        id: "pay-1044-1",
        kind: "payment",
        method: "transfer",
        amount: 60000,
        receivedAt: bkk("2026-11-20 16:00"),
        recordedBy: "Ploy",
        vat: 3925,
      },
    ],
  },
  deposits: [],
  cancel: {
    at: bkk("2026-11-24 11:00"),
    by: "customer",
    reason: "customer_request",
    note: null,
    recordedBy: "Ploy",
    credit: 60000,
  },
  chargeRules: DEFAULT_RULES,
  main: { action: "restore", rentalId: null, productName: null },
  more: [{ action: "refund" }],
  notes: "Flight changed; may book again in January.",
};

// ------------------------------------------------------------ 5. Moto Mangos

/**
 * #1047: booked on Moto Mangos (no staff member made it), pickup at 09:30
 * today and the renter not in yet. The fee the renter paid online is the
 * negative line (decision 38); the shop collects the rest at pickup.
 */
export const motoMangosOrder: OrderView = {
  ...noCancel,
  id: "ord-1047",
  number: 1047,
  code: "MM8T5V",
  status: "reserved",
  stageCounts: { out: 0, reserved: 1, returned: 0 },
  channel: "marketplace",
  currency: "THB",
  timeZone: TZ,
  locationName: "Shop 2 · Beach Road",
  createdAt: bkk("2026-11-21 08:12"),
  createdBy: null,
  firstPickupAt: bkk("2026-11-26 09:30"),
  lastReturnAt: bkk("2026-12-01 09:30"),
  holdExpiresAt: null,
  moneyAfterHoldAt: null,
  depositSum: null,
  customer: customers.mei,
  rentals: [
    {
      id: "ren-1047-1",
      productId: "prd-nmax",
      productName: "Yamaha NMAX 155",
      plate: "2ขค 1094",
      stage: "reserved",
      overdue: false,
      atRisk: false,
      shortage: false,
      pickupAt: bkk("2026-11-26 09:30"),
      returnAt: bkk("2026-12-01 09:30"),
      pickedUpAt: null,
      returnedAt: null,
      days: 5,
      total: 92000,
      lines: [
        line({
          id: "lin-1047-1",
          chargeId: "chg-1047-1",
          kind: "period",
          period: {
            n: null,
            startsAt: bkk("2026-11-26 09:30"),
            endsAt: bkk("2026-12-01 09:30"),
          },
          amount: 100000,
        }),
        line({
          id: "lin-1047-2",
          chargeId: "chg-1047-1",
          kind: "marketplace_fee",
          amount: -8000,
        }),
      ],
      actions: [{ action: "pick_up" }],
    },
  ],
  looseLines: [],
  charges: [
    {
      id: "chg-1047-1",
      kind: "booking",
      name: { kind: "booking" },
      dueAt: bkk("2026-11-26 09:30"),
      total: 92000,
      status: {
        kind: "due",
        dueAt: bkk("2026-11-26 09:30"),
        when: "today",
        left: null,
      },
    },
  ],
  totals: {
    listTotal: null,
    priceChanges: null,
    coupon: null,
    credits: null,
    total: 92000,
    net: 85981,
    vat: [{ rateBp: 700, amount: 6019 }],
    taxInclusive: true,
    deposit: 300000,
  },
  payments: { paid: 0, credit: 0, balance: 92000, dues: [{ chargeId: "chg-1047-1", at: "2026-11-20T03:00:00Z", open: 92000, total: 92000, pickupAt: null }], entries: [] },
  deposits: [
    {
      rentalId: "ren-1047-1",
      productName: "Yamaha NMAX 155",
      plate: "2ขค 1094",
      rentalStage: "reserved",
      amount: 300000,
      mode: null,
      events: [],
      topUp: null,
      longRental: false,
      toHandBack: 0,
    },
  ],
  main: { action: "pick_up", rentalId: "ren-1047-1", productName: null },
  more: [{ action: "take_payment" }, { action: "cancel_order" }],
  notes: null,
};

/** Every fixture, by a short name (tests and the look-at-it page). */
export const orderFixtures = {
  reserved: reservedOrder,
  longRental: longRentalOrder,
  returned: returnedOrder,
  canceled: canceledOrder,
  motoMangos: motoMangosOrder,
} satisfies Record<string, OrderView>;

/** The Honda Click's other orders over #1050's dates (the hover card). */
export const clickOtherOrders: OtherOrderView[] = [
  {
    orderId: "ord-1049",
    number: 1049,
    customerName: "Anna Kowalski",
    plate: "1กข 4821",
    pickupAt: bkk("2026-11-27 10:00"),
    returnAt: bkk("2026-11-30 10:00"),
    stage: "reserved",
  },
  {
    orderId: "ord-1052",
    number: null,
    customerName: null,
    plate: null,
    pickupAt: bkk("2026-12-02 09:00"),
    returnAt: bkk("2026-12-03 09:00"),
    stage: "held",
  },
];
