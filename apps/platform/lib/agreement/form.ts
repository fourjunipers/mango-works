/**
 * Settings › Agreement: the boxes, what is stored of them, and what is
 * wrong with them. Pure; the server runs checkDraft() before every save
 * (lib/agreement/save.ts), and the database checks shape and lengths again
 * (platform_private.agreement_texts_problem()).
 */
import { cleanText, overmarkedLine, unprintable, type UnprintableLine } from "./letters";

export const languages = ["en", "th"] as const;
export type Language = (typeof languages)[number];

/** The most letters of each part, as the database has them, and of tick boxes. */
export const limits = { terms: 20_000, notice: 5_000, sentence: 300, answer: 80, ticks: 5 } as const;

/** One language's boxes, as typed. */
export type LanguageDraft = {
  terms: string;
  /** Always limits.ticks of them; an empty one is none. */
  ticks: string[];
  ask: string;
  yes: string;
  no: string;
  notice: string;
};
export type Draft = Record<Language, LanguageDraft>;

/** One language's texts, as agreement_versions.texts holds them. */
export type LanguageTexts = {
  terms: string;
  ticks: string[];
  question: { ask: string; yes: string; no: string } | null;
  notice: string | null;
};
export type Texts = Partial<Record<Language, LanguageTexts>>;

/** "tick0" to "tick4": one tick box. */
export type Part = "terms" | "notice" | "ask" | "yes" | "no" | `tick${number}`;
export type Problem = { language: Language; part: Part } & (
  | { problem: "empty" }
  | { problem: "too_long"; most: number }
  | { problem: "letters"; lines: UnprintableLine[] }
  | { problem: "marks"; line: number }
  /** The other language has it (this tick box, the question), this one hasn't. */
  | { problem: "other_language" }
);

const emptyLanguage = (): LanguageDraft => ({
  terms: "",
  ticks: Array<string>(limits.ticks).fill(""),
  ask: "",
  yes: "",
  no: "",
  notice: "",
});
export const emptyDraft = (): Draft => ({ en: emptyLanguage(), th: emptyLanguage() });

/** A saved version in the boxes. */
export function draftOf(texts: Texts): Draft {
  const draft = emptyDraft();
  for (const language of languages) {
    const saved = texts[language];
    if (!saved) continue;
    draft[language] = {
      terms: saved.terms,
      ticks: draft[language].ticks.map((_, i) => saved.ticks[i] ?? ""),
      ask: saved.question?.ask ?? "",
      yes: saved.question?.yes ?? "",
      no: saved.question?.no ?? "",
      notice: saved.notice ?? "",
    };
  }
  return draft;
}

/** Is anything at all written in this language? */
export const isWritten = (draft: LanguageDraft) =>
  [draft.terms, ...draft.ticks, draft.ask, draft.yes, draft.no, draft.notice].some(
    (text) => cleanText(text).trim() !== "",
  );

/** What a browser sent, if it is the boxes; null for anything else. */
export function readDraft(value: unknown): Draft | null {
  const draft = emptyDraft();
  for (const language of languages) {
    const sent = (value as Record<string, unknown> | null)?.[language] as
      Record<string, unknown> | null | undefined;
    if (typeof sent !== "object" || sent === null) return null;
    const { ticks } = sent;
    if (
      !Array.isArray(ticks) ||
      ticks.length !== limits.ticks ||
      !ticks.every((tick) => typeof tick === "string")
    )
      return null;
    draft[language].ticks = [...ticks];
    for (const part of ["terms", "ask", "yes", "no", "notice"] as const) {
      const text = sent[part];
      if (typeof text !== "string") return null;
      draft[language][part] = text;
    }
  }
  return draft;
}

/** Several lines: no spaces at a line's end, no empty lines around the text. */
const several = (text: string) =>
  cleanText(text).replace(/ +$/gm, "").replace(/^\n+|\n+$/g, "");
const oneLine = (text: string) => cleanText(text).replace(/\s+/g, " ").trim();

/** The texts to store, or everything that is wrong, in the page's order. */
export function checkDraft(
  draft: Draft,
): { ok: true; texts: Texts } | { ok: false; problems: Problem[] } {
  const problems: Problem[] = [];
  const texts: Texts = {};
  for (const language of languages) {
    const typed = draft[language];
    if (!isWritten(typed)) continue;
    const check = (part: Part, text: string, shown: string, most: number) => {
      if ([...text].length > most) problems.push({ language, part, problem: "too_long", most });
      // Counted in the text as the box shows it, empty lines at its top included.
      const lines = unprintable(cleanText(shown));
      if (lines.length > 0) problems.push({ language, part, problem: "letters", lines });
      const line = overmarkedLine(cleanText(shown));
      if (line !== null) problems.push({ language, part, problem: "marks", line });
    };
    const need = (part: Part, text: string) => {
      if (text === "") problems.push({ language, part, problem: "empty" });
    };

    const terms = several(typed.terms);
    need("terms", terms);
    check("terms", terms, typed.terms, limits.terms);
    typed.ticks.forEach((tick, i) =>
      check(`tick${i}`, oneLine(tick), tick, limits.sentence),
    );
    const [ask, yes, no] = [oneLine(typed.ask), oneLine(typed.yes), oneLine(typed.no)];
    const asked = ask !== "" || yes !== "" || no !== "";
    for (const [part, text, most] of [
      ["ask", ask, limits.sentence],
      ["yes", yes, limits.answer],
      ["no", no, limits.answer],
    ] as const) {
      if (asked) need(part, text);
      check(part, text, typed[part], most);
    }
    const notice = several(typed.notice);
    check("notice", notice, typed.notice, limits.notice);

    texts[language] = {
      terms,
      ticks: typed.ticks.map(oneLine).filter((tick) => tick !== ""),
      question: asked ? { ask, yes, no } : null,
      notice: notice === "" ? null : notice,
    };
  }

  const { en, th } = texts;
  if (!en && !th) return { ok: false, problems: [{ language: "en", part: "terms", problem: "empty" }] };
  if (en && th) {
    // Box by box: as many in each would still let one sentence stand for another.
    draft.en.ticks.forEach((tick, i) => {
      const [inEn, inTh] = [oneLine(tick) !== "", oneLine(draft.th.ticks[i]!) !== ""];
      if (inEn !== inTh)
        problems.push({
          language: inEn ? "th" : "en",
          part: `tick${i}`,
          problem: "other_language",
        });
    });
    if (!en.question !== !th.question)
      problems.push({
        language: en.question ? "th" : "en",
        part: "ask",
        problem: "other_language",
      });
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, texts };
}
