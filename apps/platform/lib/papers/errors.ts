/**
 * This paper can't be drawn. The message names the field, never what is in
 * it: it may be a person's name or address, and it goes to a log.
 */
export class PaperContentError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`This paper can't be drawn: ${problems.join("; ")}`);
    this.name = "PaperContentError";
    this.problems = problems;
  }
}
