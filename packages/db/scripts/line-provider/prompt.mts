/**
 * The LINE script's prompt (run.mts), apart so a test can drive it with
 * fake streams.
 */
import readline from "node:readline";
import type { Readable, Writable } from "node:stream";

export type PromptStreams = { input: Readable; output: Writable };

const STDIO: PromptStreams = { input: process.stdin, output: process.stdout };

/** Asks one question; with `hidden`, what is typed is never shown. */
export function ask(
  question: string,
  hidden: boolean,
  { input, output }: PromptStreams = STDIO,
): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output, terminal: true });
    if (hidden) {
      // Echo the question, never what is typed.
      (rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = (
        text,
      ) => {
        if (text.includes(question)) output.write(text);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) output.write("\n");
      resolve(answer.trim());
    });
  });
}
