/**
 * What only the PDF says, DRAWING 2 (`agreements.drawing`), in both
 * languages. Every word the customer signed under is the page's, in v2.ts:
 * the two say the same. **Never edited** once an agreement was signed: other
 * words are another drawing, with a file of its own (words.test.ts holds
 * this one's hash). The Thai is a draft for Korn's word list.
 */
const en = {
  /** The paper to sign by hand: at its top and on every page. */
  notSigned: "To be signed by hand. Not signed yet.",
  printed: (date: string) => `Printed on ${date}`,
  times: (zone: string) => `All times are local (${zone}).`,
  version: (version: number) => `Terms, version ${version}`,
  onDevice: "Signed with a finger on the shop's device.",
  erased: "Erased",
  erasedOn: (date: string) =>
    `The signature, phone, email and address were erased on ${date}, when the shop deleted this customer's details.`,
  signMeans: (sign: string) =>
    `${sign} stands for a letter that can't be printed here.`,
};

export type PdfWords = typeof en;

const th: PdfWords = {
  notSigned: "สำหรับเซ็นด้วยปากกา ยังไม่ได้เซ็นชื่อ",
  printed: (date) => `พิมพ์เมื่อ ${date}`,
  times: (zone) => `เวลาทั้งหมดเป็นเวลาท้องถิ่น (${zone})`,
  version: (version) => `เงื่อนไข ฉบับที่ ${version}`,
  onDevice: "เซ็นด้วยนิ้วบนอุปกรณ์ของร้าน",
  erased: "ลบแล้ว",
  erasedOn: (date) =>
    `ลายเซ็น โทรศัพท์ อีเมล และที่พัก ถูกลบเมื่อ ${date} เนื่องจากร้านลบข้อมูลของลูกค้ารายนี้`,
  signMeans: (sign) => `${sign} แทนตัวอักษรที่พิมพ์ที่นี่ไม่ได้`,
};

export const pdfWords: Record<"en" | "th", PdfWords> = { en, th };
