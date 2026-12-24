/**
 * An INVENTED agreement for the tests and the pictures, in the shape of a
 * real one: about 1,500 words, an introduction, nine articles, lists inside
 * lists and a price list. No shop's own text belongs in this repo.
 */
const titles = [
  "The vehicle",
  "Riding",
  "Fuel",
  "Bringing it back",
  "Cover",
  "Damage",
  "Theft",
  "Fines",
  "Last words",
];

const article = (title: string, n: number) => `# Article ${n}: ${title}

This invented article says how the paper shop and its imaginary renter deal with "${title.toLowerCase()}". It has **no meaning at all** and binds nobody; it only has the length and the shape of a real one.

${n}.1 The renter of this example reads every line, asks when something is unclear, and keeps the example in a dry place until the story is over.
${n}.2 The example shop does the same, and answers every question before the ride begins:
  a) in words that a tired traveller understands after a long flight,
  b) with a finger on the line that the question is about, and
    - never in a hurry,
    - never in a whisper;
  c) once more if somebody asks twice.
${n}.3 Whatever article ${n} forgets to say is not said anywhere else in this example either, and nobody should go and look for it.

- The blue helmet belongs to the blue scooter of the story.
- The red helmet belongs to **nobody**, and stays on its shelf.`;

export const inventedText = [
  `The paper shop "Example Wheels" lends an imaginary scooter to an imaginary traveller. Everything below was made up for a test.

# General details

The names, the dates and the price stand elsewhere on the page. This text only carries the rules of the story, and the story has nine of them.`,
  ...titles.map((title, i) => article(title, i + 1)),
  `# Price list

- Mirror: ฿111 (**)
- Brake lever: ฿222 (**)
- Key: ฿333
  - with a new lock: ฿444
- Scratch, longer than a hand: ฿555

(**) An invented footnote: both prices of the story are for one piece.

End of the invented text.`,
].join("\n\n");

export const inventedThai = `ข้อความนี้แต่งขึ้นเพื่อการทดสอบเท่านั้น

# ข้อ 1: รถตัวอย่าง

ผู้เช่าในเรื่องนี้คืนรถ **ตรงเวลา** เสมอ

1. หมวกสีน้ำเงินอยู่กับรถสีน้ำเงิน
  ก) ไม่ให้ยืมต่อ
  ข) ไม่วางไว้กลางแดด
2. กระจกข้าง ฿111`;
