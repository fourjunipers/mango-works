/**
 * All that stands on a signed agreement in OUR words, DRAWING 2
 * (`agreements.drawing`), in both languages. The customer signs a page with
 * these words, so they are pinned with it and not in messages/*.json: **once
 * an agreement was signed with them, nothing here is ever edited.** Other
 * words are another drawing, with a file of its own. words.test.ts holds
 * this file's hash. The Thai is a draft for Korn's word list.
 */
const en = {
  title: "Rental agreement",
  order: "Order",
  /** The paper to sign by hand: at its top and on every page. */
  notSigned: "To be signed by hand. Not signed yet.",
  printed: "Printed on",

  customer: "Customer",
  name: "Name",
  nationality: "Nationality",
  phone: "Phone",
  email: "Email",
  address: "Address",
  notice: "Privacy notice",

  rental: "Rental",
  vehicle: "Vehicle",
  plate: "Plate",
  frame: "Frame no.",
  pickup: "Pickup",
  return: "Return",
  place: "Place",
  also: "Also with this booking",
  times: (zone: string) => `All times are local (${zone}).`,

  price: "Price",
  /** A line of the order without a name of its own, by its kind. */
  rentalLine: "Rental",
  item: "Item",
  extraCharge: "Extra charge",
  credit: "Credit",
  marketplaceFee: "Moto Mangos fee, paid online",
  vat: "VAT",
  total: "Total",
  deposit: "Deposit",

  terms: (version: number) => `Terms, version ${version}`,
  confirmed: "Please confirm",
  cover: "Cover",
  coverForAll: (vehicles: number) =>
    `Your answer counts for all ${vehicles} vehicles on this booking. Want it for one only? Ask the staff before you sign.`,
  coverOnOrder: "Cover is already part of this booking.",
  totalStays: "Your answer above doesn't change this total.",

  signing: "Date and signature",
  date: "Date",
  signedOn: "Signed on",
  onDevice: "Signed with a finger on the shop's device.",
  signature: "Signature",
  erased: "Erased",
  erasedOn: (date: string) =>
    `The signature, phone, email and address were erased on ${date}, when the shop deleted this customer's details.`,

  signMeans: (sign: string) => `${sign} stands for a letter that can't be printed here.`,
};

export type AgreementWords = typeof en;

const th: AgreementWords = {
  title: "สัญญาเช่า",
  order: "ออเดอร์",
  notSigned: "สำหรับลงชื่อด้วยลายมือ ยังไม่ได้ลงชื่อ",
  printed: "พิมพ์เมื่อ",

  customer: "ลูกค้า",
  name: "ชื่อ",
  nationality: "สัญชาติ",
  phone: "เบอร์โทร",
  email: "อีเมล",
  address: "ที่อยู่",
  notice: "ประกาศความเป็นส่วนตัว",

  rental: "การเช่า",
  vehicle: "รถ",
  plate: "ทะเบียน",
  frame: "เลขตัวถัง",
  pickup: "รับรถ",
  return: "คืนรถ",
  place: "สถานที่",
  also: "รายการอื่นในการจองนี้",
  times: (zone) => `เวลาทั้งหมดเป็นเวลาท้องถิ่น (${zone})`,

  price: "ราคา",
  rentalLine: "ค่าเช่า",
  item: "รายการ",
  extraCharge: "ค่าใช้จ่ายเพิ่มเติม",
  credit: "เครดิต",
  marketplaceFee: "ค่าธรรมเนียม Moto Mangos ชำระออนไลน์แล้ว",
  vat: "ภาษีมูลค่าเพิ่ม",
  total: "รวมทั้งสิ้น",
  deposit: "เงินประกันความเสียหาย",

  terms: (version) => `ข้อตกลง ฉบับที่ ${version}`,
  confirmed: "โปรดยืนยัน",
  cover: "ความคุ้มครอง",
  coverForAll: (vehicles) =>
    `คำตอบของคุณใช้กับรถทั้ง ${vehicles} คันในการจองนี้ หากต้องการเพียงคันเดียว โปรดแจ้งพนักงานก่อนลงชื่อ`,
  coverOnOrder: "การจองนี้รวมความคุ้มครองไว้แล้ว",
  totalStays: "คำตอบด้านบนไม่เปลี่ยนยอดรวมนี้",

  signing: "วันที่และลายมือชื่อ",
  date: "วันที่",
  signedOn: "ลงชื่อเมื่อ",
  onDevice: "ลงชื่อด้วยนิ้วบนอุปกรณ์ของร้าน",
  signature: "ลายมือชื่อ",
  erased: "ลบแล้ว",
  erasedOn: (date) =>
    `ลายมือชื่อ เบอร์โทร อีเมล และที่อยู่ ถูกลบเมื่อ ${date} เนื่องจากร้านลบข้อมูลของลูกค้ารายนี้`,

  signMeans: (sign) => `${sign} แทนตัวอักษรที่พิมพ์ที่นี่ไม่ได้`,
};

export const words: Record<"en" | "th", AgreementWords> = { en, th };
