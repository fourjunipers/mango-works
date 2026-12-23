/**
 * Which code draws a paper: by the version frozen with it, for as long as
 * papers are kept. A new version goes in beside the old ones; none is ever
 * taken out or changed.
 */
import type { PaperKind, Paper } from "../content";
import type { Sheet } from "../sheet";
import { v1 } from "./v1/index";

export type TemplateJob = {
  sheet: Sheet;
  paper: Paper;
  copy: boolean;
  /** In clear, from the caller; the agreement alone prints it. */
  passportNumber: string | null;
};
export type Template = (job: TemplateJob) => void;
export type TemplateSet = Record<PaperKind, Template>;

export const templates: Readonly<Record<number, TemplateSet>> = { 1: v1 };
/** The version a paper issued today is frozen with. */
export const LATEST_TEMPLATE = 1;
