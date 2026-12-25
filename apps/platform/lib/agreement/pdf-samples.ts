/**
 * The agreement as a PDF: the samples, every name and word invented. In the
 * shape the database answers (agreement_view(), agreement_offer()), so the
 * tests draw what the route draws. No shop's own text belongs in this repo.
 */
import type { OfferAnswer, SignedAnswer } from "../papers/agreement/content";
import { inventedText } from "./invented-text";

type Order = SignedAnswer["content"]["order"];
type Texts = SignedAnswer["texts"];

const bike = "10000000-0000-4000-8000-000000000001";
const helmet = "10000000-0000-4000-8000-000000000002";

export const sampleOrder: Order = {
  number: 1042,
  shop: {
    name: "Sample Scooters",
    legal_name: "Sample Scooters Co., Ltd.",
    address: "99/9 Example Road\nBangkok 10999",
    place: null,
  },
  time_zone: "Asia/Bangkok",
  bikes: [
    {
      rental_id: bike,
      name: "Honda Click 125",
      starts_at: "2026-12-25T03:00:00.000Z",
      ends_at: "2026-12-28T03:00:00.000Z",
      place: "Sample Scooters, Old Town",
      units: [{ plate: "1กข 999" }],
    },
  ],
  others: [
    {
      rental_id: helmet,
      name: "Helmet",
      starts_at: "2026-12-25T03:00:00.000Z",
      ends_at: "2026-12-28T03:00:00.000Z",
      place: "Sample Scooters, Old Town",
      quantity: 2,
    },
  ],
  lines: [
    {
      rental_id: bike,
      kind: "period",
      name: "Honda Click 125",
      from: "2026-12-25T03:00:00.000Z",
      to: "2026-12-28T03:00:00.000Z",
      quantity: 1,
      amount: 90_000,
      vat_rate_bp: 700,
      vat: 5_888,
      vat_included: true,
      cover: false,
    },
    {
      rental_id: helmet,
      kind: "extra",
      name: "Helmet",
      from: "2026-12-25T03:00:00.000Z",
      to: "2026-12-28T03:00:00.000Z",
      quantity: 2,
      amount: 10_000,
      vat_rate_bp: 700,
      vat: 654,
      vat_included: true,
      cover: false,
    },
  ],
  vat_on_top: 0,
  total: 100_000,
  deposit: 300_000,
  currency: "THB",
  decimals: 2,
  cover: false,
};

export const shortTexts: Texts = {
  terms: `# Riding

The rider of this example keeps to **the left side** of an invented road.

1. The scooter comes back:
  a) with its two helmets,
  b) with the key, and
    - never without a smile.
2. Fuel goes back **as it was**.`,
  ticks: [
    "I have a licence for this scooter.",
    "I wear a helmet on every ride.",
  ],
  question: {
    ask: "Damage cover, as the invented article 5 has it",
    yes: "Yes, I want it",
    no: "No, I don't want it",
  },
  notice: "The example shop keeps these details for this rental only.",
};

/** A finger's scribble: whole numbers, y goes down, as the page sends it. */
const strokes = [
  [
    120, 620, 150, 540, 190, 430, 235, 310, 270, 235, 300, 240, 318, 330, 332,
    450, 350, 560, 372, 625,
  ],
  [205, 480, 260, 465, 315, 455, 362, 450],
  [
    420, 610, 424, 540, 446, 495, 478, 505, 488, 560, 492, 618, 512, 548, 545,
    500, 575, 515, 582, 575, 590, 615,
  ],
  [
    630, 612, 640, 548, 668, 502, 700, 512, 708, 566, 716, 612, 745, 540, 790,
    498, 826, 530, 818, 590, 782, 616, 758, 588,
  ],
  [700, 690, 860, 640, 1010, 625, 1130, 640, 1180, 600],
  [1210, 470],
];

export const shortAgreement: SignedAnswer = {
  drawing: 2,
  way: "device",
  language: "en",
  signed_at: "2026-12-25T03:31:12.123456+00:00",
  content: {
    order: sampleOrder,
    terms: { version: 3, format: 1, hash: "00", language: "en" },
    ticks: shortTexts.ticks,
    cover: {
      answer: "no",
      question: shortTexts.question!.ask,
      chosen: shortTexts.question!.no,
    },
  },
  answer: "no",
  texts: shortTexts,
  details: {
    name: "Anna Berg",
    nationality: "SE",
    phone: "+66812345678",
    email: "anna@example.test",
    address: "Beach Hotel\nRoom 12",
  },
  strokes,
  erased_at: null,
};

const thaiOrder: Order = {
  ...sampleOrder,
  number: 1043,
  shop: {
    name: "ร้านเช่ารถปู่น้ำ",
    legal_name: "บริษัท มะม่วงทดสอบ จำกัด",
    address: "99/9 ถนนตัวอย่าง แขวงทดลอง เขตสมมติ\nกรุงเทพมหานคร 10999",
    place: null,
  },
  others: [{ ...sampleOrder.others[0]!, name: "หมวกกันน็อก" }],
  lines: [
    sampleOrder.lines[0]!,
    { ...sampleOrder.lines[1]!, name: "หมวกกันน็อก" },
  ],
};

const titles = [
  "ตัวรถ",
  "การขับขี่",
  "น้ำมัน",
  "การคืนรถ",
  "ความคุ้มครอง",
  "ความเสียหาย",
  "รถหาย",
  "ค่าปรับ",
  "ข้อสุดท้าย",
];
const article = (title: string, n: number) => `# ข้อ ${n}: ${title}

ข้อความที่แต่งขึ้นนี้เล่าว่าร้านกระดาษกับผู้เช่าในนิทานตกลงกันอย่างไรเรื่อง${title} ข้อความนี้ **ไม่มีความหมายใด ๆ** และไม่ผูกพันผู้ใดทั้งสิ้น มีไว้เพื่อให้มีความยาวและหน้าตาเหมือนของจริงเท่านั้น

${n}.1 ผู้เช่าในตัวอย่างนี้อ่านทุกบรรทัด ถามเมื่อมีสิ่งใดไม่ชัดเจน และเก็บตัวอย่างนี้ไว้ในที่แห้งจนกว่าเรื่องจะจบลงด้วยดี
${n}.2 ร้านในตัวอย่างก็ทำเช่นเดียวกัน และตอบทุกคำถามก่อนเริ่มเดินทาง:
  ก) ด้วยถ้อยคำที่นักเดินทางผู้เหนื่อยล้าเข้าใจได้หลังจากนั่งเครื่องบินมานาน
  ข) โดยชี้นิ้วไปที่บรรทัดที่ถามถึง และ
    - ไม่เร่งรีบเลย
    - ไม่กระซิบเลย
  ค) ตอบอีกครั้งหนึ่งถ้ามีผู้ใดถามเป็นครั้งที่สอง
${n}.3 สิ่งใดที่ข้อ ${n} ลืมกล่าวถึง ก็ไม่ได้กล่าวไว้ที่อื่นในตัวอย่างนี้เช่นกัน และไม่ควรมีใครออกไปตามหา

- หมวกสีน้ำเงินเป็นของรถสีน้ำเงินในนิทาน
- หมวกสีแดง **ไม่เป็นของใคร** และวางอยู่บนชั้นของมันตลอดไป`;

/** As long as a real one: about 1,500 words. */
export const longThaiTerms = [
  `ร้านกระดาษ "ล้อตัวอย่าง" ให้นักเดินทางในจินตนาการยืมรถในจินตนาการหนึ่งคัน ทุกอย่างด้านล่างนี้แต่งขึ้นเพื่อการทดสอบ`,
  ...titles.map((title, i) => article(title, i + 1)),
  `# รายการราคา

- กระจกข้าง: ฿111
- ก้านเบรก: ฿222
- กุญแจ: ฿333
  - พร้อมแม่กุญแจใหม่: ฿444

จบข้อความที่แต่งขึ้น`,
].join("\n\n");

const thaiTexts: Texts = {
  terms: longThaiTerms,
  ticks: [
    "ฉันมีใบขับขี่สำหรับรถคันนี้",
    "ฉันจะสวมหมวกกันน็อกทุกครั้งที่ขับขี่",
  ],
  question: {
    ask: "ความคุ้มครองความเสียหาย ตามข้อ 5 ที่แต่งขึ้น",
    yes: "ต้องการ",
    no: "ไม่ต้องการ",
  },
  notice: "ร้านตัวอย่างเก็บข้อมูลเหล่านี้ไว้สำหรับการเช่าครั้งนี้เท่านั้น",
};

export const longThaiAgreement: SignedAnswer = {
  ...shortAgreement,
  language: "th",
  texts: thaiTexts,
  content: {
    order: thaiOrder,
    terms: { version: 1, format: 1, hash: "00", language: "th" },
    ticks: thaiTexts.ticks,
    cover: {
      answer: "yes",
      question: thaiTexts.question!.ask,
      chosen: thaiTexts.question!.yes,
    },
  },
  answer: "yes",
  details: {
    name: "สมหญิง ผู้เช่าตัวอย่าง",
    nationality: "TH",
    phone: "+66812345678",
    email: null,
    address: null,
  },
};

export const longEnglishAgreement: SignedAnswer = {
  ...shortAgreement,
  texts: { ...shortTexts, terms: inventedText },
};

/** Short, in Thai, and after "Delete customer". */
export const erasedAgreement: SignedAnswer = {
  ...longThaiAgreement,
  texts: {
    ...thaiTexts,
    terms: `# ข้อ 1: รถตัวอย่าง

ผู้เช่าในเรื่องนี้คืนรถ **ตรงเวลา** เสมอ

1. หมวกสีน้ำเงินอยู่กับรถสีน้ำเงิน
  ก) ไม่ให้ยืมต่อ
2. กระจกข้าง ฿111`,
  },
  details: { ...longThaiAgreement.details, phone: null },
  strokes: null,
  erased_at: "2027-01-03T18:00:00+00:00",
};

export const sampleOffer: OfferAnswer = {
  order: sampleOrder,
  terms: {
    version: 3,
    format: 1,
    hash: "00",
    language: "en",
    texts: { en: shortTexts },
  },
};

export type AgreementSample = { name: string; about: string } & (
  { signed: SignedAnswer } | { offer: OfferAnswer; printedAt: string }
);

export const agreementSamples: AgreementSample[] = [
  {
    name: "20-agreement-short",
    about: "English, one bike, signed",
    signed: shortAgreement,
  },
  {
    name: "21-agreement-long-thai",
    about: "Thai, about 1,500 words of terms",
    signed: longThaiAgreement,
  },
  {
    name: "22-agreement-erased",
    about: "after Delete customer",
    signed: erasedAgreement,
  },
  {
    name: "23-agreement-to-sign",
    about: "to be signed by hand",
    offer: sampleOffer,
    printedAt: "2026-12-25T02:00:00Z",
  },
];
