/**
 * A signed agreement can't change by itself: what expected.test.ts holds for
 * the numbered papers, for the agreement's drawing 2, in a folder of its
 * own. And version 1 (the numbered papers' drawing) is held here letter for
 * letter, its templates and its expected contents both, so that the second
 * drawing can't have touched it.
 *
 * Papers with Thai sentences are held by their letters in order, not by
 * places: where Thai may break is worked out while drawing, from Node's
 * word list, and another Node may end a line one word earlier.
 *
 * A new sample, or drawing 2 before a real agreement was signed:
 *   UPDATE_PAPERS=1 npx vitest run tests/papers/expected-agreements.test.ts
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { agreementSamples } from "@/lib/agreement/pdf-samples";
import {
  drawAgreement,
  drawAgreementToSign,
} from "@/lib/papers/agreement/draw";
import { letters, paperText, readPdf } from "./read-pdf";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const text = (file: string) =>
  readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const folder = at("./expected-agreements/");

async function asText(s: (typeof agreementSamples)[number]) {
  const how = { test: true, compress: false };
  const pages = readPdf(
    "signed" in s
      ? await drawAgreement(s.signed, how)
      : await drawAgreementToSign(s.offer, { ...how, printedAt: s.printedAt }),
  );
  if ("signed" in s && s.signed.language === "th")
    return `letters\n${letters(paperText(pages)).replace(/.{100}/gu, "$&\n")}\n`;
  return (
    pages
      .map((page, i) =>
        [
          `page ${i + 1} ${sha(page.content)}`,
          ...page.runs.map((r) =>
            [
              r.x.toFixed(2),
              r.y.toFixed(2),
              r.size,
              r.font,
              r.turned ? "turned" : "",
              JSON.stringify(r.text),
            ].join(" "),
          ),
        ].join("\n"),
      )
      .join("\n") + "\n"
  );
}

describe("the agreement samples' content", () => {
  it.each(agreementSamples.map((s) => [s.name, s] as const))(
    "%s",
    async (name, s) => {
      const drawn = await asText(s);
      if (process.env.UPDATE_PAPERS === "1" && !process.env.CI)
        writeFileSync(`${folder}${name}.txt`, drawn);
      expect(drawn).toBe(text(`${folder}${name}.txt`));
    },
  );
  it("no file is left over from a sample that is gone", () => {
    expect(readdirSync(folder).sort()).toEqual(
      agreementSamples.map((s) => `${s.name}.txt`).sort(),
    );
  });
});

describe("version 1 stays as it is", () => {
  const all = (path: string) =>
    readdirSync(at(path))
      .sort()
      .map((name) => `${name} ${sha(text(at(path + name)))}`)
      .join("\n");
  // Changed twice since. The credit card at the counter (20270101003700) added
  // the method "terminal" to check.ts and labels.ts, one line each. The
  // invoice (20270101003820) changed what only a bill and an order summary
  // draw, before the first of either could be made: samples 13 and 14 changed
  // with it, and the other 15 did not.
  it("its templates, letter for letter", () => {
    expect(sha(all("../../lib/papers/templates/v1/"))).toBe(
      "a72349adfcfed62d6ea52eba7b341ff74451a76cb94113b300a4888d43fa5316",
    );
  });
  // expected.test.ts draws every sample and compares it with these files.
  it("the contents of its 17 samples, letter for letter", () => {
    expect(readdirSync(at("./expected/"))).toHaveLength(17);
    expect(sha(all("./expected/"))).toBe(
      "3f7073422824be571d89bccb000ff9cf58846dae657a24ae4fb523a2323a94b3",
    );
  });
});
