/**
 * The sample papers, every name invented. Mark and Korn look at them,
 * the CI job compares them, and the sample route draws one inside a built
 * app. The figures are the plan's own cases (its section 3).
 */
import type {
  Buyer,
  Paper,
  PaperContent,
  PaperLine,
  RateGroup,
  Seller,
} from "./content";
import { withBreakPoints } from "./thai";

export type Sample = {
  /** The file's name, without ".pdf". */
  name: string;
  /** What to look at, for "look at these first.txt". */
  about: string;
  paper: Paper;
  copy: boolean;
  /** Agreement: as the route would hand it over, decrypted. */
  passportNumber?: string;
};

const thaiShop: Seller = {
  legal_name: "บริษัท มะม่วงทดสอบ จำกัด",
  trade_name: "Sample Scooters",
  address: "99/9 ถนนตัวอย่าง แขวงทดลอง เขตสมมติ\nกรุงเทพมหานคร 10999",
  tax_id: "0000000000000",
  branch: { type: "head_office" },
  phone: "+66 2 000 0000",
  email: "hello@sample-scooters.example",
  footer: "ขอบคุณที่ใช้บริการ",
  how_to_pay: null,
};

const smallShop: Seller = {
  ...thaiShop,
  legal_name: "ร้านเช่ารถปู่น้ำ",
  trade_name: null,
  tax_id: null,
  branch: null,
  email: null,
  footer: null,
};

const yenShop: Seller = {
  legal_name: "Sample Cycles G.K.",
  trade_name: null,
  address: "1-2-3 Example, Sample-ku\nTokyo 100-0000",
  tax_id: "T0000000000000",
  branch: null,
  phone: "+81 3 0000 0000",
  email: "hello@sample-cycles.example",
  footer: null,
  how_to_pay: null,
};

const person = (name: string, more: Partial<Buyer> = {}): Buyer => ({
  name,
  address: null,
  tax_id: null,
  branch: null,
  nationality: null,
  passport_encrypted: null,
  ...more,
});

const company = person("บริษัท ผู้เช่าตัวอย่าง จำกัด", {
  address:
    "11/1 ซอยสมมติ 5 ถนนที่ไม่มีจริง ตำบลน้ำใส อำเภอเมือง เชียงใหม่ 50999",
  tax_id: "0000000000001",
  branch: { type: "branch", number: "00002" },
});

const line = (more: Partial<PaperLine>): PaperLine => ({
  kind: "charge",
  charge: "rental",
  title: "Honda Click 125i",
  plate: "1กข 1234",
  starts: "2026-12-24T10:00",
  ends: "2026-12-27T10:00",
  quantity: null,
  list_price: null,
  discount: null,
  amount: 150000,
  rates: [700],
  ...more,
});

/** A line that is no rental: no plate, no dates. */
const plain = (more: Partial<PaperLine>): PaperLine =>
  line({
    charge: "other",
    title: null,
    plate: null,
    starts: null,
    ends: null,
    ...more,
  });

const vat = (gross: number, net: number, tax: number): RateGroup => ({
  rate_bp: 700,
  gross,
  net,
  vat: tax,
});
const noVat = (gross: number): RateGroup => ({
  rate_bp: null,
  gross,
  net: gross,
  vat: 0,
});

const content = (more: Partial<PaperContent>): PaperContent => ({
  language: "th",
  seller: thaiShop,
  buyer: person("Anna Sampleson"),
  order: { number: 1042, place: "Sample Scooters อ่อนนุช" },
  lines: [line({})],
  rate_groups: [vat(150000, 140187, 9813)],
  prices_include_vat: true,
  payment: { method: "cash", at: "2026-12-24T09:42" },
  corrects: null,
  reason: null,
  reason_typed: null,
  deposit_slip_numbers: null,
  deposit_held_after: null,
  deposit_return: null,
  bill: null,
  agreement: null,
  ...more,
});

const paper = (
  more: Omit<Partial<Paper>, "content"> & { content: PaperContent },
): Paper => ({
  kind: "tax_invoice",
  template_version: 1,
  number: "TI-2026-00042",
  date: "2026-12-24",
  currency: "THB",
  currency_exponent: 2,
  total: 150000,
  status: "issued",
  replaces: null,
  ...more,
});

/** 200 letters without one space, the worst a name can be. */
export const longName = "ผู้เช่ากำปั่นน้ำที่ปี่ญู่ฐานฏิบัติ"
  .repeat(12)
  .slice(0, 200);

const longAddress =
  "อาคารตัวอย่างทาวเวอร์ ชั้นที่ 27 ห้องเลขที่ 2701-2709 เลขที่ 1234/56-78 หมู่ที่ 9 ซอยสมมติราษฎร์อุทิศ 101/1 แยก 5 " +
  "ถนนที่ไม่มีอยู่จริงสายใหม่ แขวงทดลองเหนือ เขตบางตัวอย่าง กรุงเทพมหานคร 10999 ประเทศไทย\nc/o Sample Hotel and Residence, 8th floor reception desk";

const fortyLines = Array.from({ length: 40 }, (_, i) =>
  i % 4 === 3
    ? plain({
        charge: "item",
        title: "หมวกกันน็อก",
        quantity: 2,
        amount: 10700,
      })
    : line({
        title: ["Honda Click 125i", "Yamaha NMAX 155", "Honda PCX 160"][i % 4]!,
        plate: `${(i % 9) + 1}กข ${1000 + i}`,
        amount: 107000,
      }),
);

const terms = [
  "1. ผู้เช่าต้องมีใบอนุญาตขับขี่ที่ใช้ได้ตลอดเวลาที่เช่า และต้องสวมหมวกกันน็อกทุกครั้งที่ขับขี่หรือซ้อนท้าย หากผู้เช่าขับขี่โดยไม่มีใบอนุญาตหรือไม่สวมหมวกกันน็อก ผู้เช่ารับผิดชอบค่าปรับและความเสียหายที่เกิดขึ้นทั้งหมดด้วยตนเอง",
  "2. ผู้เช่ารับรถในสภาพที่บันทึกไว้ข้างต้น และจะคืนรถในสภาพเดิมพร้อมน้ำมันเท่ากับตอนรับรถ ยกเว้นการสึกหรอตามปกติ",
  "3. หากรถเสียหายหรือสูญหาย ผู้เช่าต้องแจ้งร้านทันทีและห้ามซ่อมรถเองโดยไม่ได้รับความยินยอมจากร้าน ร้านอาจหักค่าเสียหายจากเงินประกันตามจำนวนที่เกิดขึ้นจริง และจะคืนเงินส่วนที่เหลือพร้อมใบคืนเงินประกันในวันที่คืนรถ",
  "4. ห้ามนำรถออกนอกประเทศ ห้ามให้ผู้อื่นขับขี่โดยไม่ได้รับอนุญาต และห้ามใช้รถในการแข่งขัน",
  "5. หากต้องการเช่าต่อ ผู้เช่าต้องแจ้งร้านก่อนเวลาคืนรถ มิฉะนั้นร้านอาจคิดค่าเช่าเพิ่มเป็นรายวัน",
];
const sampleTerms = [
  "ข้อความตัวอย่างเท่านั้น ร้านแต่ละร้านเขียนสัญญาของตนเอง",
  ...terms,
  ...terms.map((t, i) => t.replace(/^\d+/, String(i + 6))),
  "SAMPLE TEXT ONLY. Each shop writes its own agreement. The renter returns the motorbike in the condition recorded above, with as much fuel as at pickup, at the time and place named on the first page.",
]
  .map(withBreakPoints)
  .join("\n\n");

export const samples: readonly Sample[] = [
  {
    name: "01-tax-invoice-company",
    about:
      "Tax invoice / receipt, VAT inside the price, for a Thai company (case A)",
    copy: false,
    paper: paper({ content: content({ buyer: company }) }),
  },
  {
    name: "02-tax-invoice-discount-copy",
    about: "VAT on top, 10% discount, the second print: COPY (case H2)",
    copy: true,
    paper: paper({
      number: "TI-2026-00043",
      total: 144450,
      content: content({
        prices_include_vat: false,
        lines: [line({ list_price: 150000, discount: 15000, amount: 144450 })],
        rate_groups: [vat(144450, 135000, 9450)],
        payment: { method: "transfer", at: "2026-12-24T09:42" },
      }),
    }),
  },
  {
    name: "03-tax-invoice-english-canceled",
    about:
      "English labels only, one thing with and one without VAT, CANCELED (case K)",
    copy: false,
    paper: paper({
      number: "TI-2026-00044",
      total: 200000,
      status: "canceled",
      content: content({
        language: "en",
        lines: [
          line({}),
          plain({
            charge: "lost_item",
            title: "Helmet",
            quantity: 1,
            amount: 50000,
            rates: [null],
          }),
        ],
        rate_groups: [vat(150000, 140187, 9813), noVat(50000)],
      }),
    }),
  },
  {
    name: "04-tax-invoice-40-lines",
    about:
      "An order of 40 lines over several pages: head and number come back on each",
    copy: false,
    paper: paper({
      number: "TI-2026-00045",
      total: 3317000,
      replaces: "TI-2026-00041",
      content: content({
        buyer: company,
        lines: fortyLines,
        rate_groups: [vat(3317000, 3100000, 217000)],
      }),
    }),
  },
  {
    name: "05-receipt-long-name",
    about:
      "Receipt of a shop without VAT, a name of 200 letters and a long address",
    copy: false,
    paper: paper({
      kind: "receipt",
      number: "RC-2026-00007",
      content: content({
        seller: smallShop,
        buyer: person(longName, { address: longAddress }),
        lines: [line({ rates: [null] })],
        rate_groups: [noVat(150000)],
      }),
    }),
  },
  {
    name: "06-receipt-from-deposit",
    about: "Damage paid from the deposit, no VAT (case D)",
    copy: false,
    paper: paper({
      kind: "receipt",
      number: "RC-2026-00008",
      date: "2026-12-27",
      total: 120000,
      content: content({
        lines: [
          plain({
            charge: "damage",
            title: "กระจกมองข้างซ้ายแตก",
            amount: 120000,
            rates: [null],
          }),
        ],
        rate_groups: [noVat(120000)],
        payment: { method: "deposit", at: "2026-12-27T10:15" },
      }),
    }),
  },
  {
    name: "07-credit-note",
    about:
      "500.00 returned on case A's invoice: old value, right value, difference, VAT (case G)",
    copy: false,
    paper: paper({
      kind: "credit_note",
      number: "CN-2026-00003",
      date: "2026-12-26",
      total: 50000,
      content: content({
        buyer: company,
        lines: [line({ ends: "2026-12-26T10:00", amount: 50000 })],
        rate_groups: [vat(50000, 46729, 3271)],
        payment: { method: "cash", at: "2026-12-26T10:05" },
        corrects: {
          number: "TI-2026-00042",
          date: "2026-12-24",
          figures: { original: 140187, right: 93458, difference: 46729 },
          earlier: [],
          invoice_left: [{ rate_bp: 700, net: 140187, vat: 9813 }],
        },
        reason: "shorter_rental",
      }),
    }),
  },
  {
    name: "08-credit-note-second",
    about:
      "A second credit note on 01's invoice after 07: it names 07 and starts from what 07 left; money that no charge gave back, a typed reason",
    copy: false,
    paper: paper({
      kind: "credit_note",
      number: "CN-2026-00005",
      date: "2026-12-28",
      total: 20000,
      content: content({
        buyer: company,
        lines: [plain({ kind: "returned", charge: null, amount: 20000 })],
        rate_groups: [vat(20000, 18692, 1308)],
        payment: { method: "transfer", at: "2026-12-28T16:30" },
        corrects: {
          number: "TI-2026-00042",
          date: "2026-12-24",
          figures: { original: 93458, right: 74766, difference: 18692 },
          earlier: ["CN-2026-00003"],
          invoice_left: [{ rate_bp: 700, net: 93458, vat: 6542 }],
        },
        reason: "other",
        reason_typed: "ลูกค้าคืนรถก่อนกำหนดเพราะฝนตก",
      }),
    }),
  },
  {
    name: "09-refund-receipt",
    about: "Money given back on a receipt without VAT",
    copy: false,
    paper: paper({
      kind: "refund_receipt",
      number: "RF-2026-00002",
      date: "2026-12-26",
      total: 50000,
      content: content({
        seller: smallShop,
        lines: [
          line({ ends: "2026-12-26T10:00", amount: 50000, rates: [null] }),
        ],
        rate_groups: [noVat(50000)],
        payment: { method: "cash", at: "2026-12-26T10:05" },
        corrects: {
          number: "RC-2026-00007",
          date: "2026-12-24",
          figures: null,
          earlier: [],
          invoice_left: null,
        },
        reason: "shorter_rental",
      }),
    }),
  },
  {
    name: "10-deposit-slip",
    about: "A deposit of 3,000.00 taken: not a sale, no VAT (case C)",
    copy: false,
    paper: paper({
      kind: "deposit_slip",
      number: "DP-2026-00011",
      total: 300000,
      content: content({
        lines: [
          line({
            kind: "deposit",
            charge: null,
            title: null,
            amount: 300000,
            rates: [null],
          }),
        ],
        rate_groups: [],
        deposit_held_after: 300000,
      }),
    }),
  },
  {
    name: "11-deposit-return-slip",
    about:
      "1,800.00 of it given back, 1,200.00 kept for damage: taken, kept, returned (case D)",
    copy: false,
    paper: paper({
      kind: "deposit_return_slip",
      number: "DR-2026-00009",
      date: "2026-12-27",
      total: 180000,
      content: content({
        lines: [
          line({
            kind: "deposit",
            charge: null,
            title: null,
            amount: 180000,
            rates: [null],
          }),
        ],
        rate_groups: [],
        payment: { method: "cash", at: "2026-12-27T10:20" },
        deposit_slip_numbers: [{ number: "DP-2026-00011", amount: null }],
        deposit_held_after: 0,
        deposit_return: {
          taken: 300000,
          kept: [
            {
              charge: "damage",
              title: "กระจกมองข้างซ้ายแตก",
              amount: 120000,
            },
          ],
          returned_earlier: 0,
        },
      }),
    }),
  },
  {
    name: "12-agreement",
    about:
      "Rental agreement: long Thai text, passport number, lines to fill in by hand, signatures",
    copy: false,
    passportNumber: "X0000000",
    paper: paper({
      kind: "agreement",
      number: null,
      content: content({
        buyer: person("Anna Sampleson", {
          address: "1 Invented Street, 0000 Nowhere",
          nationality: "Danish",
          passport_encrypted: "v1:not-a-real-one",
        }),
        lines: [],
        rate_groups: [],
        payment: null,
        agreement: {
          vehicles: [
            {
              name: "Honda Click 125i",
              plate: "1กข 1234",
              frame_number: "SAMPLEFRAME000001",
              starts: "2026-12-24T10:00",
              ends: "2026-12-27T10:00",
              pickup_place: "Sample Scooters อ่อนนุช",
              return_place: "Sample Scooters อ่อนนุช",
              odometer: { value: 12480, unit: "km" },
              fuel_eighths: 6,
              damage: [
                "รอยขีดข่วนที่บังโคลนหน้าด้านซ้าย",
                "กระจกมองข้างขวาหลวม",
              ],
            },
          ],
          deposit: 300000,
          terms: sampleTerms,
          terms_version: 1,
        },
      }),
    }),
  },
  {
    name: "13-invoice",
    about:
      "A bill for what is still owed, by when and how to pay, and the deposit apart: no word and no VAT figure of a tax paper (case E)",
    copy: false,
    paper: paper({
      kind: "invoice",
      number: "INV-2026-00001",
      total: 100000,
      content: content({
        seller: {
          ...thaiShop,
          how_to_pay:
            "KBank 000-0-00000-0, Sample Scooters Co., Ltd.\nPromptPay 0000000000000",
        },
        buyer: company,
        payment: null,
        bill: {
          order_total: 150000,
          paid: 50000,
          due: 100000,
          credit: 0,
          due_on: "2026-12-27",
          papers: [
            { number: "TI-2026-00046", date: "2026-12-24", total: 50000 },
          ],
          deposit: { held: 0, due: 300000 },
        },
      }),
    }),
  },
  {
    name: "14-order-summary-yen",
    about:
      "An order summary of a shop in Japan: yen have no decimals, 10% inside",
    copy: false,
    paper: paper({
      kind: "order_summary",
      number: null,
      currency: "JPY",
      currency_exponent: 0,
      total: 3300,
      content: content({
        language: "en",
        seller: yenShop,
        order: { number: 12, place: "Sample Cycles Tokyo" },
        payment: null,
        lines: [
          line({
            title: "City bicycle",
            plate: null,
            amount: 3300,
            rates: [1000],
          }),
        ],
        rate_groups: [{ rate_bp: 1000, gross: 3300, net: 3000, vat: 300 }],
        bill: {
          order_total: 3300,
          paid: 3300,
          due: 0,
          credit: 0,
          due_on: null,
          papers: [
            { number: "TI-2026-00001", date: "2026-12-20", total: 1100 },
            { number: "TI-2026-00002", date: "2026-12-24", total: 2200 },
          ],
          deposit: null,
        },
      }),
    }),
  },
  {
    name: "15-tax-invoice-footer-branch",
    about:
      "Three last lines, a company with a branch and (on purpose) no address and no tax ID, two VAT rates, and a name typed with the tone marks before the vowels",
    copy: false,
    paper: paper({
      number: "TI-2026-00047",
      total: 250000,
      content: content({
        seller: {
          ...thaiShop,
          footer:
            "ขอบคุณที่ใช้บริการ Thank you for riding with us\nเปิดทุกวัน 08:00-20:00 Open every day\nกรุณาเก็บเอกสารนี้ไว้ Please keep this paper",
        },
        buyer: person("บริษัท ท\u0E48\u0E35ปร\u0E36กษา ก\u0E48ิงแก้ว จำกัด", {
          branch: { type: "branch", number: "00002" },
        }),
        lines: [
          line({}),
          plain({
            charge: "item",
            title: "หมวกกันน็อก",
            quantity: 2,
            amount: 100000,
            rates: [1000],
          }),
        ],
        rate_groups: [
          vat(150000, 140187, 9813),
          { rate_bp: 1000, gross: 100000, net: 90909, vat: 9091 },
        ],
      }),
    }),
  },
  {
    name: "16-deposit-return-in-parts",
    about:
      "The second return of one deposit, in English: kept for two things, returned earlier, still held",
    copy: false,
    paper: paper({
      kind: "deposit_return_slip",
      number: "DR-2026-00012",
      date: "2026-12-28",
      total: 50000,
      content: content({
        language: "en",
        lines: [
          line({
            kind: "deposit",
            charge: null,
            title: null,
            amount: 50000,
            rates: [null],
          }),
        ],
        rate_groups: [],
        payment: { method: "transfer", at: "2026-12-28T16:30" },
        deposit_slip_numbers: [{ number: "DP-2026-00011", amount: null }],
        deposit_held_after: 30000,
        deposit_return: {
          taken: 300000,
          kept: [
            { charge: "damage", title: "Left mirror", amount: 80000 },
            { charge: "fuel", title: null, amount: 40000 },
          ],
          returned_earlier: 100000,
        },
      }),
    }),
  },
  {
    name: "17-deposit-return-two-slips",
    about:
      "The rest of two deposits; the damage charge that 1,200.00 was kept for was removed later, so it says where that money went",
    copy: false,
    paper: paper({
      kind: "deposit_return_slip",
      number: "DR-2026-00013",
      date: "2026-12-29",
      total: 180000,
      content: content({
        lines: [
          line({
            kind: "deposit",
            charge: null,
            title: null,
            amount: 180000,
            rates: [null],
          }),
        ],
        rate_groups: [],
        payment: { method: "cash", at: "2026-12-29T11:00" },
        deposit_slip_numbers: [
          { number: "DP-2026-00011", amount: 200000 },
          { number: "DP-2026-00014", amount: 100000 },
        ],
        deposit_held_after: 0,
        deposit_return: {
          taken: 300000,
          kept: [{ charge: null, title: null, amount: 120000 }],
          returned_earlier: 0,
        },
      }),
    }),
  },
];

/** A sample by its name. Throws for a name that isn't one. */
export function sample(name: string): Sample {
  const found = samples.find((s) => s.name === name);
  if (!found) throw new Error(`No sample paper ${name}`);
  return found;
}
