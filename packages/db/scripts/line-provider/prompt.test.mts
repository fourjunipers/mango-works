import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { ask } from "./prompt.mts";

/** An output stream that keeps everything written to it. */
function screen(columns: number) {
  const written: string[] = [];
  const output = new Writable({
    write(chunk, _encoding, done) {
      written.push(String(chunk));
      done();
    },
  });
  Object.assign(output, { columns, isTTY: true });
  return { output, text: () => written.join("") };
}

const QUESTION = "LINE Channel secret: ";

// The Opus review of 755e395: readline redraws the question and everything
// typed so far on Backspace or a line wrap, so a filter that lets through
// whatever contains the question showed 31 of 32 characters.
describe("ask, hidden", () => {
  it("shows the question and nothing typed, through Backspace and line wraps", async () => {
    for (const columns of [80, 24]) {
      const input = new PassThrough();
      const out = screen(columns);
      const answer = ask(QUESTION, true, { input, output: out.output });
      input.write("abc0123456789");
      input.write("\x7f"); // Backspace
      input.write("\b"); // and the other Backspace
      input.write("defdefdefdefdefdefdefdef");
      input.write("\r");
      expect(await answer).toBe("abc01234567defdefdefdefdefdefdefdef");
      expect(out.text(), `${columns} columns`).toBe(`${QUESTION}\n`);
    }
  });

  it("not hidden: what is typed is shown", async () => {
    const input = new PassThrough();
    const out = screen(80);
    const answer = ask("LINE Login channel ID: ", false, { input, output: out.output });
    input.write("2012189656\r");
    expect(await answer).toBe("2012189656");
    expect(out.text()).toContain("2012189656");
  });
});
