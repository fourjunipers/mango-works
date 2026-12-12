/**
 * The LINE script's prompt (run.mts), apart so a test can drive it with
 * fake streams.
 */
import readline from "node:readline";
import { Writable, type Readable } from "node:stream";

export type PromptStreams = { input: Readable; output: Writable };

const STDIO: PromptStreams = { input: process.stdin, output: process.stdout };

/** Asks one question; with `hidden`, what is typed is never shown. */
export function ask(
  question: string,
  hidden: boolean,
  { input, output }: PromptStreams = STDIO,
): Promise<string> {
  return new Promise((resolve) => {
    if (!hidden) {
      const rl = readline.createInterface({ input, output, terminal: true });
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer.trim());
      });
      return;
    }
    // Hidden: the question is written here, once, and readline gets an
    // output that goes nowhere, so nothing it draws (what is typed, or the
    // whole line redrawn on Backspace or a wrap) reaches the screen. It is
    // still a terminal interface, so a real terminal is put in raw mode and
    // does not echo the keys itself.
    output.write(question);
    const nowhere = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    const rl = readline.createInterface({ input, output: nowhere, terminal: true });
    rl.question("", (answer) => {
      rl.close();
      output.write("\n");
      resolve(answer.trim());
    });
  });
}
