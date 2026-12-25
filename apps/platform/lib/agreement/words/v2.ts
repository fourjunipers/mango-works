/**
 * Our own words on the page a customer signs, DRAWING VERSION 2
 * (agreements.drawing). They are part of what was signed: the page, the
 * signed page shown later and its PDF all take them from here.
 *
 * NEVER EDITED once a shop uses it. Other words are a new drawing version
 * with a file of its own; v2.test.ts holds this file's hash. Words that
 * nobody signs ("Please answer this question") are in messages/.
 */
const en = {
  title: "Rental agreement",
  order: "Order {number}",
  details: "Your details",
  notice: "Privacy notice",
  read: "I have read it",
  name: "Name",
  nationality: "Nationality",
  phone: "Phone",
  email: "Email",
  address: "Where you are staying (hotel or address)",
  rental: "Your rental",
  plate: "Plate",
  frame: "Frame number",
  pickup: "Pickup",
  return: "Return",
  place: "Place",
  also: "Also with this booking",
  quantity: "{count} × {name}",
  price: "Price",
  extra: "Extra charge",
  credit: "Credit",
  creditFor: "Credit, {name}",
  fee: "Booking fee",
  vat: "VAT",
  total: "Total",
  deposit: "Deposit",
  terms: "Terms",
  ticks: "Please confirm",
  cover: "Please choose",
  coverVehicles:
    "Your answer counts for all {count} vehicles on this booking. Want it for one only? Ask the staff before you sign.",
  coverOnOrder: "Cover is already part of this booking.",
  sign: "Date and signature",
  date: "Date",
  answerTotal: "Your answer above doesn't change this total.",
  signature: "Signature",
};

export type Words = Record<keyof typeof en, string>;

const th: Words = {
  title: "สัญญาเช่า",
  order: "ออเดอร์ {number}",
  details: "ข้อมูลของคุณ",
  notice: "ประกาศความเป็นส่วนตัว",
  read: "ฉันอ่านแล้ว",
  name: "ชื่อ",
  nationality: "สัญชาติ",
  phone: "โทรศัพท์",
  email: "อีเมล",
  address: "ที่พักระหว่างเช่า",
  rental: "รายการเช่าของคุณ",
  plate: "ทะเบียน",
  frame: "หมายเลขตัวถัง",
  pickup: "รับรถ",
  return: "คืนรถ",
  place: "สถานที่",
  also: "รายการอื่นในการจองนี้",
  quantity: "{count} × {name}",
  price: "ราคา",
  extra: "ค่าใช้จ่ายเพิ่มเติม",
  credit: "เครดิต",
  creditFor: "เครดิต, {name}",
  fee: "ค่าธรรมเนียมการจอง",
  vat: "ภาษีมูลค่าเพิ่ม",
  total: "รวม",
  deposit: "เงินมัดจำ",
  terms: "เงื่อนไข",
  ticks: "โปรดยืนยัน",
  cover: "โปรดเลือก",
  coverVehicles:
    "คำตอบของคุณใช้กับรถทั้ง {count} คันในการจองนี้ หากต้องการเพียงคันเดียว โปรดแจ้งพนักงานก่อนเซ็นชื่อ",
  coverOnOrder: "การจองนี้รวมความคุ้มครองไว้แล้ว",
  sign: "วันที่และลายเซ็น",
  date: "วันที่",
  answerTotal: "คำตอบของคุณด้านบนไม่ทำให้ยอดรวมนี้เปลี่ยนแปลง",
  signature: "ลายเซ็น",
};

export const words: Record<"en" | "th", Words> = { en, th };

/** "Order {number}" with its number. */
export const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (place, name: string) => String(values[name] ?? place));
