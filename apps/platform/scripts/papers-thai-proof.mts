/**
 * Writes one page of Thai drawn large, for a person to look at: do the vowels
 * and tone marks sit right? A test can say that a letter is there and where
 * it was put, not that it looks right.
 *
 *   npm run papers:thai-proof -w @mango/platform -- <file.pdf>
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Sheet } from "../lib/papers/sheet";

const [file] = process.argv.slice(2);
if (!file) throw new Error("Name a file to write");
const sheet = new Sheet({
  compress: true,
  title: "Thai proof",
  language: "th",
  date: "2026-12-24",
  footer: null,
});
const words = "น้ำ  ที่  ผู้เช่า  กำก  ปี่  บริษัท จำกัด";
sheet.text(words, { size: 46 });
sheet.text(words, { size: 46, bold: true });
sheet.rule();
sheet.text(
  "ที่ไม่ใช่ ที่ใช้ ป้ำ ฝ้ำ ฟ้า ฝั่ง ปั้น ปู่ ฐุ ญู กู้ ชั้น ซื้อ เสื้อ",
  {
    size: 38,
  },
);
sheet.text("ใบกำกับภาษี ใบเสร็จรับเงิน เงินประกันความเสียหาย สิ้นสุด", {
  size: 38,
});
sheet.text("ที่ไม่ใช่ ที่ใช้ ซื้อ ปั้น", { size: 38, bold: true });
// Typed in the wrong order (the mark before its vowel): both halves of this
// line must look alike.
sheet.text(
  "ท\u0E48\u0E35 ก\u0E49\u0E31น ป\u0E48\u0E35 สิทธ\u0E4C\u0E34 = ท\u0E35\u0E48 ก\u0E31\u0E49น ป\u0E35\u0E48 สิทธ\u0E34\u0E4C",
  { size: 38 },
);
sheet.text(
  "ขนาดจริง: ผู้เช่าต้องคืนรถในสภาพเดิมพร้อมน้ำมันเท่ากับตอนรับรถ ถนนที่ไม่มีจริง ขอบคุณที่ใช้บริการ",
  { size: 10 },
);
writeFileSync(
  resolve(process.env.INIT_CWD ?? ".", file),
  await sheet.finish({ test: false, across: null }),
);
