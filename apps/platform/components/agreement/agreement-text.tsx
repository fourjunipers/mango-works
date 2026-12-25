import { readTerms, type Words } from "@/lib/agreement/terms";
import { cn } from "@/lib/utils";

/** 16 px a level: the third still has room for its words on a phone. */
const indent = ["", "ml-4", "ml-8"];

function Line({ words }: { words: Words }) {
  return words.map((word, i) =>
    word.bold ? <strong key={i}>{word.text}</strong> : <span key={i}>{word.text}</span>,
  );
}

function Lines({ lines }: { lines: Words[] }) {
  return lines.map((words, i) => (
    <span key={i} className="block">
      <Line words={words} />
    </span>
  ));
}

/**
 * A shop's text as its customers will read it: headings, paragraphs and
 * lists built here from the signs (lib/agreement/terms.ts), and the letters
 * put in as letters. Never as HTML.
 */
export function AgreementText({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-sm leading-relaxed wrap-anywhere">
      {readTerms(text).map((block, i) =>
        block.kind === "heading" ? (
          <h4 key={i} className="pt-3 text-base font-semibold first:pt-0">
            <Line words={block.words} />
          </h4>
        ) : block.kind === "item" ? (
          <div key={i} className={cn("flex gap-2", indent[block.level])}>
            <span className={cn("shrink-0", block.mark === null && "select-none")}>
              {block.mark ?? "•"}
            </span>
            <span className="min-w-0">
              <Lines lines={block.lines} />
            </span>
          </div>
        ) : (
          <p key={i} className={indent[block.level]}>
            <Lines lines={block.lines} />
          </p>
        ),
      )}
    </div>
  );
}
