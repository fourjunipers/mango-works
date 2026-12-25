/** An offer as platform.agreement_offer() answers one, for tests. Everything in it is invented. */
import type { Offer } from "./offer";

export const annaDetails = {
  name: "Anna Berg",
  nationality: "SE",
  phone: "+66812345678",
  email: "anna@example.test",
  address: "Beach Hotel\nRoom 12",
};

export const ORDER_ID = "11111111-1111-4111-8111-111111111111";
export const PAGE_KEY = "22222222-2222-4222-8222-222222222222";
const CLICK = "33333333-3333-4333-8333-333333333333";
const HELMET = "44444444-4444-4444-8444-444444444444";

/** 17:30 UTC on 24 December is already 25 December in Bangkok. */
export const SHOP_NOW = "2026-12-24T17:30:00.000Z";

export const offerFixture = (): Offer => ({
  order: {
    number: 1042,
    shop: { name: "Island Bikes", legal_name: "Island Bikes Co., Ltd.", address: "1 Beach Road\nKoh Tao", place: null },
    time_zone: "Asia/Bangkok",
    bikes: [
      {
        rental_id: CLICK,
        name: "Honda Click",
        starts_at: "2026-12-25T03:00:00.000Z",
        ends_at: "2026-12-28T03:00:00.000Z",
        place: "Main shop",
        units: [{ plate: "1กก 1234" }],
      },
    ],
    others: [
      {
        rental_id: HELMET,
        name: "Helmet",
        starts_at: "2026-12-25T03:00:00.000Z",
        ends_at: "2026-12-28T03:00:00.000Z",
        place: "Main shop",
        quantity: 2,
      },
    ],
    lines: [
      {
        rental_id: CLICK, kind: "period", name: "Honda Click", from: "2026-12-25T03:00:00.000Z", to: "2026-12-28T03:00:00.000Z",
        quantity: 1, amount: 90000, vat_rate_bp: null, vat: 0, vat_included: null, cover: false,
      },
    ],
    vat_on_top: 0,
    total: 90000,
    deposit: 300000,
    currency: "THB",
    decimals: 2,
    cover: false,
  },
  order_hash: "a".repeat(64),
  terms: {
    version: 3,
    format: 1,
    hash: "b".repeat(64),
    language: "en",
    texts: {
      en: {
        terms: "# Fuel\n\nBring it back full.",
        ticks: ["I have a licence.", "I wear a helmet."],
        question: { ask: "Cover, see Article 5", yes: "Yes, please", no: "No, thank you" },
        notice: "We keep your name for the rental.",
      },
      th: {
        terms: "# น้ำมัน\n\nเติมให้เต็มก่อนคืน",
        ticks: ["ฉันมีใบขับขี่", "ฉันจะสวมหมวกกันน็อก"],
        question: { ask: "รับความคุ้มครอง ดูข้อ 5", yes: "รับ", no: "ไม่รับ" },
        notice: "เราเก็บชื่อของคุณไว้สำหรับการเช่า",
      },
    },
  },
});

export const signature = [[100, 200, 160, 120, 240, 260, 330, 110], [380, 190, 460, 180]];
