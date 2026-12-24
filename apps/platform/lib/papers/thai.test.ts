import { describe, expect, it } from "vitest";
import { clean, clusters, withBreakPoints, wrapText } from "./thai";

/** One letter is as wide as another; marks above and below take no width. */
const measure = (text: string) =>
  [...text].filter((c) => !/\p{Mn}/u.test(c)).length;
const wrap = (text: string, width: number) => wrapText(text, width, measure);

describe("letters that belong together", () => {
  it.each([
    ["น้ำ", ["น้ำ"]],
    ["ที่", ["ที่"]],
    ["ผู้เช่า", ["ผู้", "เช่า"]],
    ["กำก", ["กำ", "ก"]],
    ["ปี่", ["ปี่"]],
    ["บริษัท", ["บ", "ริ", "ษั", "ท"]],
    ["จำกัด", ["จำ", "กั", "ด"]],
    ["ไทย", ["ไท", "ย"]],
    ["กะ", ["กะ"]],
    ["ต่างๆ", ["ต่า", "งๆ"]],
    // A silenced letter stays with the one before it.
    ["ยนต์", ["ย", "นต์"]],
    ["สิทธิ์", ["สิ", "ทธิ์"]],
    ["(ab)", ["(a", "b)"]],
    ["é", ["é"]],
  ])("%s", (word, parts) => {
    expect(clusters(word)).toEqual(parts);
  });
});

describe("line breaks", () => {
  it("breaks at spaces first", () => {
    expect(wrap("บริษัท ผู้เช่าตัวอย่าง จำกัด", 14)).toEqual(
      ["บริษัท", "ผู้เช่าตัวอย่าง", "จำกัด"].map((s) => s),
    );
  });

  it("never parts a letter from its vowel or tone mark, at any width", () => {
    const text = "น้ำที่ผู้เช่ากำกปี่บริษัทจำกัดเงินประกันความเสียหายยนต์";
    const allowed = new Set<number>();
    let at = 0;
    for (const part of clusters(text)) allowed.add((at += part.length));
    // Three: the widest piece here (เช่า). Narrower, even that must be parted.
    for (let width = 3; width <= 40; width++) {
      const lines = wrap(text, width);
      expect(lines.join("")).toBe(text);
      let end = 0;
      for (const line of lines) {
        end += line.length;
        expect(allowed.has(end), `width ${width}, after ${line}`).toBe(true);
        expect(line).not.toMatch(/^[\u0E30-\u0E3A\u0E45-\u0E4E]/);
        expect(line).not.toMatch(/[\u0E40-\u0E44]$/);
      }
    }
  });

  it("loses no letter: the last ด of จำกัด (react-pdf issue 1982)", () => {
    for (let width = 1; width <= 20; width++)
      expect(wrap("บริษัท จำกัด", width).join("").replace(/ /g, "")).toBe(
        "บริษัทจำกัด",
      );
  });

  it("keeps the lines somebody typed, and blank ones", () => {
    expect(wrap("a\n\nb", 9)).toEqual(["a", "", "b"]);
  });

  it("uses break points and doesn't print them", () => {
    expect(wrap("ผู้เช่า\u200Bต้อง\u200Bแจ้ง", 9)).toEqual([
      "ผู้เช่าต้อง",
      "แจ้ง",
    ]);
  });

  it("fills a line with a word too long for one, and no line is too wide", () => {
    const lines = wrap("ab " + "x".repeat(25) + " cd", 10);
    expect(lines).toEqual(["ab", "x".repeat(10), "x".repeat(10), "xxxxx cd"]);
  });
});

describe("a piece wider than its line", () => {
  it.each([
    ["dots", ".".repeat(40)],
    ["!!!!", `ab${"!".repeat(40)}`],
    ["closing marks", `ab${")]}".repeat(12)}`],
    ["opening marks", `${"([".repeat(20)}ab`],
    ["ๆ and ฯ", `ก${"ๆฯ".repeat(20)}`],
    ["leading vowels", "เแโ".repeat(12)],
  ])("%s: parted, nothing lost", (_, text) => {
    for (const width of [1, 7, 10, 39]) {
      const lines = wrap(text, width);
      for (const line of lines)
        expect(measure(line)).toBeLessThanOrEqual(width);
      expect(lines.join("")).toBe(text);
    }
  });
  it("a letter still keeps its marks", () => {
    for (const line of wrap("น้ำๆๆๆๆๆๆๆๆๆๆที่".repeat(3), 4))
      expect(line).not.toMatch(/^[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/);
  });
});

describe("break points for long Thai text", () => {
  it("stand between words, inside no cluster, and change no letter", () => {
    const text = "ผู้เช่าต้องแจ้งร้านก่อนเวลาคืนรถ 125 cc";
    const broken = withBreakPoints(text);
    expect(broken).toContain("\u200B");
    expect(broken.replaceAll("\u200B", "")).toBe(text);
    const ends = new Set<number>([0]);
    let at = 0;
    for (const part of clusters(text)) ends.add((at += part.length));
    at = 0;
    for (const c of broken) {
      if (c === "\u200B") expect(ends.has(at)).toBe(true);
      else at += c.length;
    }
  });
  it("twice is the same as once", () => {
    const once = withBreakPoints("ผู้เช่าต้องแจ้งร้าน");
    expect(withBreakPoints(once)).toBe(once);
  });
});

describe("text as it is drawn", () => {
  it("puts a tone mark typed after ำ where it belongs", () => {
    expect(clean("นำ้")).toBe("น้ำ");
    expect(clean("น\u0E4D\u0E49า")).toBe("น้ำ");
    expect(clean("น\u0E49\u0E4Dา")).toBe("น้ำ");
    expect(clean("ก\u0E4Dา")).toBe("กำ");
  });
  it.each([..."ัิีึืุู"].flatMap((v) => [..."่้๊๋"].map((t) => [v, t])))(
    "puts a tone mark typed before its vowel after it: %s %s",
    (vowel, tone) => {
      expect(clean(`ท${tone}${vowel}`)).toBe(`ท${vowel}${tone}`);
      expect(clean(`ท${vowel}${tone}`)).toBe(`ท${vowel}${tone}`);
    },
  );
  it("a pin: ็ stands in the vowel's place, so a tone mark typed before it goes after it", () => {
    for (const tone of "่้๊๋") {
      expect(clean(`ก${tone}็`)).toBe(`ก็${tone}`);
      expect(clean(`ก็${tone}`)).toBe(`ก็${tone}`);
    }
  });
  it("the silencing mark the same way: ธ + ์ + ิ is ธิ์", () => {
    expect(clean("สิทธ์ิ")).toBe("สิทธิ์");
    expect(clean("พันธ์ุ")).toBe("พันธุ์");
  });
  it("drops what is invisible and turns odd spaces into plain ones", () => {
    expect(clean("a\u00A0b\tc\uFEFF\u200Dd\r\ne")).toBe("a b cd\ne");
  });
});
