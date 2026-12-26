/**
 * Every word version 1 prints, Thai and English. In the code and not in
 * messages/*.json: a paper issued with these words keeps them, whatever the
 * app says later. The Thai is a draft for Korn's word list.
 */
import type {
  PaperKind,
  PaperLine,
  PaperReason,
  PaymentDetails,
} from "../../content";

export type Label = readonly [th: string, en: string];

export const titles: Record<PaperKind, Label> = {
  tax_invoice: ["ใบกำกับภาษี/ใบเสร็จรับเงิน", "Tax invoice / Receipt"],
  receipt: ["ใบเสร็จรับเงิน", "Receipt"],
  credit_note: ["ใบลดหนี้", "Credit note"],
  refund_receipt: ["ใบรับเงินคืน", "Refund receipt"],
  deposit_slip: ["ใบรับเงินประกันความเสียหาย", "Deposit slip"],
  deposit_return_slip: ["ใบคืนเงินประกันความเสียหาย", "Deposit return slip"],
  invoice: ["ใบแจ้งหนี้", "Invoice"],
  agreement: ["สัญญาเช่า", "Rental agreement"],
  order_summary: ["สรุปรายการเช่า", "Order summary"],
};

export const charges: Record<NonNullable<PaperLine["charge"]>, Label | null> = {
  rental: ["ค่าเช่า", "Rental"],
  extension: ["ค่าเช่าเพิ่ม", "Extension"],
  item: null,
  damage: ["ค่าเสียหาย", "Damage"],
  lost_item: ["ของหาย", "Lost item"],
  fuel: ["ค่าน้ำมัน", "Fuel"],
  cleaning: ["ค่าทำความสะอาด", "Cleaning"],
  other: null,
};

export const lineKinds: Record<Exclude<PaperLine["kind"], "charge">, Label> = {
  advance: ["ชำระล่วงหน้า", "Paid in advance"],
  returned: ["เงินที่คืน", "Money returned"],
  deposit: ["เงินประกันความเสียหาย", "Deposit against damage"],
};

export const methods: Record<PaymentDetails["method"], Label> = {
  cash: ["เงินสด", "Cash"],
  transfer: ["โอนเงิน", "Bank transfer"],
  card: ["บัตร", "Card"],
  promptpay: ["พร้อมเพย์", "PromptPay"],
  terminal: ["บัตรเครดิต", "Credit card"],
  deposit: ["หักจากเงินประกัน", "Paid from the deposit"],
  other: ["อื่น ๆ", "Other"],
};

export const reasons: Record<PaperReason, Label> = {
  shorter_rental: ["ลดระยะเวลาเช่า", "Shorter rental"],
  price_changed: ["ราคาเปลี่ยนแปลง", "Price changed"],
  booking_canceled: ["ยกเลิกการจอง", "Booking canceled"],
  item_removed: ["นำรายการออก", "Item removed"],
  other: ["อื่น ๆ", "Other"],
};

export const words = {
  number: ["เลขที่", "No."],
  date: ["วันที่", "Date"],
  order: ["ออเดอร์", "Order"],
  taxId: ["เลขประจำตัวผู้เสียภาษี", "Tax ID"],
  headOffice: ["สำนักงานใหญ่", "Head office"],
  branch: ["สาขาที่", "Branch"],
  /** Over a buyer's branch, or "Head office", that has no tax ID by it. */
  office: ["สาขา", "Branch"],
  phone: ["โทร.", "Tel."],
  customer: ["ลูกค้า", "Customer"],
  renter: ["ผู้เช่า", "Renter"],
  shop: ["ร้าน", "Shop"],
  walkIn: ["ลูกค้าทั่วไป", "Walk-in customer"],
  item: ["รายการ", "Item"],
  vat: ["ภาษี", "VAT"],
  noVat: ["ไม่มีภาษี", "no VAT"],
  amount: ["จำนวนเงิน", "Amount"],
  amountWithVat: ["จำนวนเงินรวมภาษี", "Amount incl. VAT"],
  listPrice: ["ราคา", "Price"],
  listPriceBeforeVat: ["ราคาก่อนภาษี", "Price before VAT"],
  discount: ["ส่วนลด", "Discount"],
  beforeVat: ["มูลค่าก่อนภาษีมูลค่าเพิ่ม", "Before VAT"],
  vatAt: ["ภาษีมูลค่าเพิ่ม", "VAT"],
  withoutVat: ["ในจำนวนนี้ไม่มีภาษี", "of which without VAT"],
  total: ["รวมทั้งสิ้น", "Total"],
  totalReturned: ["รวมเงินที่คืน", "Total returned"],
  paidBy: ["ชำระโดย", "Paid by"],
  returnedBy: ["คืนโดย", "Returned by"],
  corrects: ["อ้างถึงเอกสารเลขที่", "Corrects paper no."],
  dated: ["ลงวันที่", "dated"],
  earlierNotes: ["ใบลดหนี้ก่อนหน้า", "Earlier credit notes"],
  originalValue: ["มูลค่าตามเอกสารเดิม", "Original value"],
  rightValue: ["มูลค่าที่ถูกต้อง", "Correct value"],
  difference: ["ผลต่าง", "Difference"],
  reason: ["เหตุผล", "Reason"],
  replaces: ["ออกแทนเลขที่", "Replaces no."],
  notASale: ["ไม่ใช่การขาย ไม่มีภาษีมูลค่าเพิ่ม", "Not a sale, no VAT"],
  // What a bill is, without the names of the papers it is not: nothing on
  // it reads tax invoice or receipt, in either language (part 2.4).
  aBill: [
    "ใบแจ้งยอดที่ยังค้างชำระ ไม่ใช่การยืนยันว่าได้รับเงินแล้ว",
    "A bill. It confirms no payment.",
  ],
  anOverview: [
    "ภาพรวมของออเดอร์ ไม่ใช่การยืนยันว่าได้รับเงินแล้ว",
    "An overview of the order. It confirms no payment.",
  ],
  depositApart: [
    "เงินประกันความเสียหาย: ไม่ใช่การขาย ไม่รวมในยอดข้างต้น",
    "Deposit: not a sale, not in the amount above",
  ],
  depositToPay: ["เงินประกันที่ยังต้องชำระ", "Deposit still to pay"],
  depositSlip: ["ใบรับเงินประกันเลขที่", "Deposit slip no."],
  stillHeld: ["เงินประกันที่ร้านยังถือไว้", "Deposit still held"],
  depositTaken: ["เงินประกันที่รับไว้", "Deposit taken"],
  keptFor: ["หักไว้สำหรับ", "Kept for"],
  movedToCredit: ["ย้ายไปเป็นเครดิตของออเดอร์", "Moved to the order's credit"],
  returnedEarlier: ["คืนไปแล้วก่อนหน้านี้", "Returned earlier"],
  orderTotal: ["ยอดรวมของออเดอร์", "Order total"],
  paid: ["ชำระแล้ว", "Paid"],
  due: ["ยอดค้างชำระ", "Amount due"],
  credit: ["เครดิตคงเหลือ", "Credit"],
  dueOn: ["ครบกำหนด", "Due"],
  howToPay: ["วิธีชำระเงิน", "How to pay"],
  papersIssued: ["เอกสารที่ออกแล้ว", "Papers already issued"],
  nationality: ["สัญชาติ", "Nationality"],
  address: ["ที่อยู่", "Address"],
  passport: ["เลขหนังสือเดินทาง", "Passport no."],
  licence: [
    "เลขใบอนุญาตขับขี่ / วันหมดอายุ",
    "Driving licence no. / valid until",
  ],
  vehicle: ["รถ", "Vehicle"],
  plate: ["ทะเบียน", "Plate"],
  frame: ["เลขตัวถัง", "Frame no."],
  pickup: ["รับรถ", "Pickup"],
  return: ["คืนรถ", "Return"],
  odometer: ["เลขไมล์", "Odometer"],
  fuel: ["น้ำมัน", "Fuel"],
  damage: ["ความเสียหายที่มีอยู่", "Known damage"],
  price: ["ค่าเช่ารวม", "Total price"],
  deposit: ["เงินประกันความเสียหาย", "Deposit"],
  terms: ["ข้อตกลง", "Terms"],
  termsVersion: ["ข้อตกลงฉบับที่", "Terms, version"],
  signature: ["ลงชื่อ", "Signature"],
  copy: ["สำเนา", "COPY"],
  canceled: ["ยกเลิก", "CANCELED"],
} as const satisfies Record<string, Label>;
