import "server-only";
/**
 * drawPaper(): a frozen paper in, a PDF out. It reads two font files and
 * nothing else: no database, no clock, no language table. The same paper
 * with the same marks is the same file, byte for byte.
 *
 * Nothing is stored. The route that sends it (part 2.1) reads the paper as
 * the signed-in member, asks here, and forgets the answer.
 */
import { parsePaper, versionOf } from "./check";
import { limits } from "./content";
import { PaperContentError } from "./errors";
import { unprintable } from "./fonts";
import { Sheet } from "./sheet";
import {
  templates as allTemplates,
  type TemplateVersion,
} from "./templates/index";
import { textProblem } from "./thai";

/**
 * A letter Sarabun hasn't: Cyrillic, Greek, Chinese, Arabic, an emoji. The
 * paper is not drawn (it is listed as missing, and "Take payment" asks for
 * the name in English letters); it would print empty boxes.
 */
export class UnprintableTextError extends Error {
  /** Where: "buyer.name". Never what is in it. */
  readonly field: string;
  readonly characters: string[];

  constructor(field: string, characters: string[]) {
    super(`This paper has letters that can't be printed, in ${field}`);
    this.name = "UnprintableTextError";
    this.field = field;
    this.characters = characters;
  }
}

export type DrawOptions = {
  /** TEST across every page: `!papersAreLive()`. No default, on purpose. */
  test: boolean;
  /** COPY / สำเนา on every page: every print after the first. */
  copy: boolean;
  /** "Print": the browser that opens the file is asked to print it. */
  print?: boolean;
  /** Agreement: the number in clear, decrypted by the route. Never stored. */
  passportNumber?: string | null;
  /** false: readable content, for the tests that compare it. */
  compress?: boolean;
  /** Tests only. */
  templates?: Readonly<Record<number, TemplateVersion>>;
};

/** Refuses the first text of the paper that can't be printed. */
function assertPrintable(value: unknown, field: string) {
  if (typeof value === "string") {
    const characters = unprintable(value);
    if (characters.length > 0)
      throw new UnprintableTextError(field, characters);
  } else if (value && typeof value === "object")
    for (const [key, inner] of Object.entries(value))
      assertPrintable(inner, field ? `${field}.${key}` : key);
}

export async function drawPaper(
  value: unknown,
  options: DrawOptions,
): Promise<Uint8Array> {
  const versions = options.templates ?? allTemplates;
  const paper = parsePaper(value, versions);
  const version = versionOf(paper, versions);
  const { content } = paper;
  let passportNumber =
    paper.kind === "agreement" ? (options.passportNumber ?? null) : null;
  if (passportNumber !== null) {
    const problem = textProblem(passportNumber, limits.code);
    // Blank is none: the line to fill in by hand is printed.
    if (problem?.code === "empty") passportNumber = null;
    else if (problem)
      throw new PaperContentError([`passport number: ${problem.message}`]);
  }
  assertPrintable(
    { ...content, buyer: { ...content.buyer, passport_encrypted: null } },
    "",
  );
  assertPrintable([paper.number, paper.replaces], "number");
  assertPrintable(passportNumber, "passport number");

  const sheet = new Sheet({
    compress: options.compress ?? true,
    // Shown as the window's title: the paper's name and number, no person.
    title: [
      version.title(paper.kind),
      paper.number ?? `#${content.order.number}`,
    ].join(" "),
    language: content.language,
    date: paper.date,
    footer: content.seller.footer,
  });
  version.draw[paper.kind]({
    sheet,
    paper,
    copy: options.copy,
    passportNumber,
  });
  return sheet.finish({
    test: options.test,
    print: options.print ?? false,
    across:
      paper.status === "canceled" ? version.canceled(content.language) : null,
  });
}
