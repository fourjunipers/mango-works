/**
 * Which code reads and draws a paper: by the version frozen with it, for as
 * long as papers are kept. A new version goes in beside the old ones; none
 * is ever taken out or changed.
 */
import type { PaperKind, Paper } from "../content";
import type { Sheet } from "../sheet";
import { readPaper } from "./v1/check";
import { v1 } from "./v1/index";
import { titles, words } from "./v1/labels";
import { howToPayLines } from "./v1/parts";

export type TemplateJob = {
  sheet: Sheet;
  paper: Paper;
  copy: boolean;
  /** In clear, from the caller; the agreement alone prints it. */
  passportNumber: string | null;
};
export type Template = (job: TemplateJob) => void;
export type TemplateSet = Record<PaperKind, Template>;

/** All that a version is: what it holds, how it looks, what it is called. */
export type TemplateVersion = {
  /** The paper, checked. Throws PaperContentError if it can't be right. */
  read: (value: unknown) => Paper;
  draw: TemplateSet;
  /** "How to pay" in the lines it is printed in, to measure it too. */
  howToPayLines: (sheet: Sheet, text: string) => string[];
  /** The paper's name, for the window it is shown in. */
  title: (kind: PaperKind) => string;
  /** What stands across a canceled one. */
  canceled: (language: "th" | "en") => string;
};

export const templates: Readonly<Record<number, TemplateVersion>> = {
  1: {
    read: readPaper,
    draw: v1,
    howToPayLines,
    title: (kind) => titles[kind][1],
    canceled: (language) =>
      language === "th" ? words.canceled.join(" / ") : words.canceled[1],
  },
};
/** The version a paper issued today is frozen with. */
export const LATEST_TEMPLATE = 1;
