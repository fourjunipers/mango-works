"use client";

import { useTranslations } from "next-intl";
import {
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import { Panel } from "@/components/action-form";
import { AgreementText } from "@/components/agreement/agreement-text";
import { describedBy, Field, inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  draftOf,
  emptyDraft,
  isWritten,
  languages,
  type Draft,
  type Language,
  type LanguageDraft,
  type Part,
  type Problem,
  type Texts,
} from "@/lib/agreement/form";
import { cleanText, letterName, pastedText } from "@/lib/agreement/letters";
import type { SaveAnswer } from "@/lib/agreement/save";
import { hasStruckThrough } from "@/lib/agreement/struck";
import { answered } from "@/lib/no-answer";
import { oneAtATime } from "@/lib/one-at-a-time";
import { cn } from "@/lib/utils";
import { saveAgreementAction } from "./actions";

type Answer = SaveAnswer | { ok: false; reason: "no_answer" };
const boxId = (part: Part) => `agreement-${part}`;

/**
 * A paste is plain text (lib/agreement/letters.ts), and so is a text dropped
 * with the mouse: put in by the browser's own command where it has one, so
 * that Undo takes it back. Answers whether it had struck-through words.
 */
function putPlain(
  event: ClipboardEvent<HTMLTextAreaElement> | DragEvent<HTMLTextAreaElement>,
  data: DataTransfer,
): boolean {
  const text = data.getData("text/plain");
  const struck = hasStruckThrough(data.getData("text/html"));
  if (text !== "") {
    event.preventDefault();
    const box = event.currentTarget;
    const plain = pastedText(text);
    if (!document.execCommand("insertText", false, plain)) {
      box.setRangeText(plain, box.selectionStart, box.selectionEnd, "end");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  return struck;
}

/**
 * Puts the cursor where the mouse lets go. A browser that can't tell leaves
 * it where it was.
 */
function cursorTo(box: HTMLTextAreaElement, x: number, y: number) {
  box.focus();
  const at = document.caretPositionFromPoint?.(x, y);
  if (at?.offsetNode === box) box.setSelectionRange(at.offset, at.offset);
}

/** Puts the cursor in the box a problem is about, on the letter if it is one. */
function goTo(problem: Problem) {
  const box = document.getElementById(boxId(problem.part));
  if (!(box instanceof HTMLTextAreaElement)) return;
  box.focus();
  const line =
    problem.problem === "letters"
      ? problem.lines[0]!.line
      : problem.problem === "marks"
        ? problem.line
        : null;
  if (line === null) return;
  const lines = box.value.split("\n");
  const start = lines.slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0);
  box.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
}

/**
 * Settings › Agreement's form: one language's boxes at a time, one Save for
 * both, which makes a new version of the agreement. What was typed stays in
 * the boxes whatever a Save answers.
 */
export function AgreementForm({
  slug,
  newest,
}: {
  slug: string;
  newest: { version: number; texts: Texts } | null;
}) {
  const t = useTranslations("Settings.agreement");
  const tCommon = useTranslations("Common");
  const [draft, setDraft] = useState<Draft>(() =>
    newest ? draftOf(newest.texts) : emptyDraft(),
  );
  const [base, setBase] = useState(newest?.version ?? 0);
  const [language, setLanguage] = useState<Language>(
    newest && !newest.texts.en ? "th" : "en",
  );
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [saving, setSaving] = useState(false);
  /** The boxes a paste with struck-through words went into, until a Save. */
  const [struck, setStruck] = useState<readonly string[]>([]);
  const turn = useRef(oneAtATime());
  /** Words moved from one of these boxes: the browser moves them itself. */
  const ownWords = useRef(false);
  // Closed until the page is awake: a paste before that would go in as the
  // browser likes it, with no word about struck-through text.
  const awake = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const boxes = draft[language];
  const problems =
    answer && !answer.ok && answer.reason === "check" ? answer.problems : [];

  useEffect(() => {
    if (answer && !answer.ok && answer.reason === "check") goTo(answer.problems[0]!);
  }, [answer]);

  function change(changed: Partial<LanguageDraft>) {
    setDraft((now) => ({ ...now, [language]: { ...now[language], ...changed } }));
    // "Saved" is about what was in the boxes before.
    setAnswer((now) => (now?.ok ? null : now));
  }

  async function save() {
    if (!turn.current.take()) return;
    setSaving(true);
    setAnswer(null);
    const next = await answered<Answer>(
      () => saveAgreementAction(slug, base, draft),
      { ok: false, reason: "no_answer" },
    );
    if (next.ok) {
      setBase(next.version);
      setStruck([]);
    } else if (next.reason === "check") setLanguage(next.problems[0]!.language);
    setAnswer(next);
    setSaving(false);
    turn.current.release();
  }

  const problemText = (problem: Problem): string => {
    const other = t(`language.${problem.language === "en" ? "th" : "en"}`);
    switch (problem.problem) {
      case "empty":
        return t(
          problem.part === "terms"
            ? "errors.noTerms"
            : problem.part === "ask"
              ? "errors.noQuestion"
              : "errors.noAnswer",
        );
      case "too_long":
        return t("errors.tooLong", { most: problem.most });
      case "marks":
        return t("errors.marks", { line: problem.line });
      case "other_language":
        return t(problem.part.startsWith("tick") ? "errors.otherTicks" : "errors.otherQuestion", {
          other,
        });
      case "letters": {
        const several = problem.part === "terms" || problem.part === "notice";
        return problem.lines
          .slice(0, 10)
          .map(({ line, letters }) => {
            const names = letters.slice(0, 10).map(letterName).join(" ");
            return several
              ? t("errors.lettersInLine", { line, letters: names })
              : t("errors.letters", { letters: names });
          })
          .join(" ");
      }
    }
  };
  const errorAt = (...parts: Part[]) =>
    problems
      .filter((p) => p.language === language && parts.includes(p.part))
      .map(problemText)
      .join(" ") || undefined;

  /** What every box has, whatever its size. */
  const box = (part: Part, value: string, set: (text: string) => void) => {
    const error = errorAt(part);
    return {
      id: boxId(part),
      value,
      lang: language,
      readOnly: saving || !awake,
      autoComplete: "off",
      "aria-invalid": error ? true : undefined,
      onChange: (event: { target: { value: string } }) => set(event.target.value),
      onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
        if (saving) return;
        const place = `${language}.${part}`;
        const { selectionStart, selectionEnd, value: before } = event.currentTarget;
        const wholeBox = selectionStart === 0 && selectionEnd === before.length;
        if (putPlain(event, event.clipboardData)) setStruck((now) => [...now, place]);
        // Another text in its place: the old one's warning goes with it.
        else if (wholeBox) setStruck((now) => now.filter((p) => p !== place));
      },
      onDragStart: () => {
        ownWords.current = true;
      },
      onDragEnd: () => {
        ownWords.current = false;
      },
      onDrop: (event: DragEvent<HTMLTextAreaElement>) => {
        if (ownWords.current) return;
        // A file would open in the page's place, and the text would be gone.
        event.preventDefault();
        if (saving) return;
        cursorTo(event.currentTarget, event.clientX, event.clientY);
        if (putPlain(event, event.dataTransfer))
          setStruck((now) => [...now, `${language}.${part}`]);
      },
    };
  };
  const struckAt = (part: Part) =>
    struck.includes(`${language}.${part}`) && (
      <p
        role="alert"
        className="rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
      >
        {t("struck")}
      </p>
    );

  /** A short text of one or two lines. */
  const short = (
    part: Part,
    label: string,
    value: string,
    set: (text: string) => void,
    help?: string,
  ) => (
    <div className="space-y-2">
      <Field id={boxId(part)} label={label} help={help} error={errorAt(part)}>
        <textarea
          {...box(part, value, set)}
          rows={2}
          aria-describedby={describedBy(boxId(part), { help, error: errorAt(part) })}
          className={cn(inputClass, "h-auto py-2")}
        />
      </Field>
      {struckAt(part)}
    </div>
  );

  /** A long text with its finished look beside it, below it on a phone. */
  const long = (part: "terms" | "notice", rows: number) => (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="min-w-0 space-y-2">
        <Field
          id={boxId(part)}
          label={t(`${part}.box`)}
          error={errorAt(part)}
        >
          <Signs id={`${boxId(part)}-help`} />
          <textarea
            {...box(part, boxes[part], (text) => change({ [part]: text }))}
            rows={rows}
            placeholder={t(`${part}.placeholder`)}
            aria-describedby={describedBy(boxId(part), {
              help: true,
              error: errorAt(part),
            })}
            className={cn(inputClass, "h-auto py-2 leading-relaxed")}
          />
        </Field>
        {struckAt(part)}
      </div>
      <Look
        id={`${boxId(part)}-look`}
        language={language}
        text={boxes[part]}
        label={t("look")}
        empty={t("lookEmpty")}
      />
    </div>
  );

  // Told about the languages in use; before the first word, about this one.
  const inUse = languages.filter((l) => isWritten(draft[l]));
  const noNotice = (inUse.length > 0 ? inUse : [language]).filter(
    (l) => cleanText(draft[l].notice).trim() === "",
  );

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset>
        <legend className="text-sm font-medium">{t("languages.legend")}</legend>
        <p className="text-sm text-muted-foreground">{t("languages.help")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {languages.map((l) => (
            <Button
              key={l}
              type="button"
              variant={l === language ? "default" : "outline"}
              aria-pressed={l === language}
              className="h-11 px-4"
              onClick={() => setLanguage(l)}
            >
              {t(`language.${l}`)}
              <span className="ml-1.5 text-xs opacity-80">
                {isWritten(draft[l]) ? t("languages.written") : t("languages.empty")}
              </span>
            </Button>
          ))}
        </div>
      </fieldset>

      {/* A box of its own for each language, so Undo never brings the other's words. */}
      <div key={language} className="space-y-5">
        <Panel title={t("terms.title")} intro={t("terms.intro")}>
          {long("terms", 22)}
        </Panel>

        <Panel title={t("ticks.title")} intro={t("ticks.intro")}>
          <div className="space-y-4">
            {boxes.ticks.map((tick, i) => (
              <div key={i}>
                {short(`tick${i}`, t("ticks.box", { number: i + 1 }), tick, (text) =>
                  change({ ticks: boxes.ticks.map((old, n) => (n === i ? text : old)) }),
                )}
              </div>
            ))}
          </div>
        </Panel>

        <Panel title={t("question.title")} intro={t("question.intro")}>
          <div className="space-y-4">
            {short("ask", t("question.ask"), boxes.ask, (ask) => change({ ask }))}
            <div className="grid gap-4 sm:grid-cols-2">
              {short("yes", t("question.yes"), boxes.yes, (yes) => change({ yes }), t("question.yesHelp"))}
              {short("no", t("question.no"), boxes.no, (no) => change({ no }), t("question.noHelp"))}
            </div>
          </div>
        </Panel>

        <Panel title={t("notice.title")} intro={t("notice.intro")}>
          {long("notice", 8)}
        </Panel>
      </div>

      {noNotice.length > 0 && (
        <p
          role="note"
          className="rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
        >
          {t("notice.missing", {
            languages: noNotice.map((l) => t(`language.${l}`)).join(", "),
          })}
        </p>
      )}

      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t("saveHelp")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="h-11 px-6" disabled={saving || !awake}>
            {saving ? tCommon("saving") : tCommon("save")}
          </Button>
          {answer?.ok ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("saved", { version: answer.version })}
            </p>
          ) : (
            answer === null &&
            !saving && (
              <p className="text-sm text-muted-foreground">
                {base > 0 ? t("version", { version: base }) : t("noVersion")}
              </p>
            )
          )}
        </div>
        {answer && !answer.ok && (
          <p role="alert" className="text-sm text-destructive">
            {answer.reason === "check"
              ? t("errors.check", { count: answer.problems.length })
              : answer.reason === "stale"
                ? t("errors.stale", { version: answer.version })
                : t(`errors.${answer.reason}`)}
            {answer.reason === "stale" && (
              <a
                href={`/${slug}/settings/agreement`}
                target="_blank"
                className="ml-1 inline-flex min-h-11 items-center font-medium underline"
              >
                {t("errors.staleOpen")}
              </a>
            )}
          </p>
        )}
      </div>
    </form>
  );
}

/** How the signs are typed, above the box: one example a line. */
function Signs({ id }: { id: string }) {
  const t = useTranslations("Settings.agreement.signs");
  const sign = (words: ReactNode) => (
    <code className="rounded bg-muted px-1 py-0.5 font-mono whitespace-pre text-foreground">
      {words}
    </code>
  );
  return (
    <div id={id} className="space-y-1 text-xs text-muted-foreground">
      <p>{t("label")}</p>
      <ul className="list-disc space-y-1 pl-4">
        {(["heading", "bullet", "number", "deeper", "bold"] as const).map((line) => (
          <li key={line}>{t.rich(line, { sign })}</li>
        ))}
        <li>{t("paragraph")}</li>
      </ul>
      <p>{t("only")}</p>
    </div>
  );
}

function Look({
  id,
  language,
  text,
  label,
  empty,
}: {
  id: string;
  language: Language;
  text: string;
  label: string;
  empty: string;
}) {
  // A long text is drawn when the typing leaves time for it.
  const shown = cleanText(useDeferredValue(text));
  return (
    <div className="min-w-0 space-y-1.5">
      <h3 id={id} className="text-sm font-medium">
        {label}
      </h3>
      <div
        role="region"
        aria-labelledby={id}
        tabIndex={0}
        className="max-h-[36rem] overflow-y-auto rounded-md border bg-background p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {shown.trim() === "" ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <div lang={language}>
            <AgreementText text={shown} />
          </div>
        )}
      </div>
    </div>
  );
}
