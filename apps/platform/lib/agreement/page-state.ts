/**
 * The customer's page as a state (components/agreement/customer-page.tsx).
 * Pure. Two rules carry it:
 * - what is signed is what was on the screen when it was signed, so any
 *   change of a detail, a tick or the answer empties the signature;
 * - after an answer that got lost nothing can be typed until it is known
 *   whether the page was signed: the same words are sent again.
 */
import type { Need, Place, SignAnswer } from "./answer";
import { detailFields, detailProblem, type DetailField, type Details } from "./details";
import type { Language, LanguageTexts } from "./form";
import type { Offer } from "./offer";
import { strokesProblem, type Strokes } from "./strokes";

type End = Extract<SignAnswer, { kind: "signed" | "order_changed" | "hold_expired" | "key_used" | "over" }>;
export type Said = Exclude<SignAnswer["kind"], End["kind"]>;

export type PageState = {
  offer: Offer;
  language: Language;
  details: Details;
  /** "I have read it", under the privacy notice. */
  read: boolean;
  ticks: boolean[];
  cover: "yes" | "no" | null;
  strokes: Strokes;
  /** Is there something to lose? Then leaving asks first. */
  touched: boolean;
  /** `closed`: an answer got lost, only Try again is open. `done`: over, everything typed is gone. */
  phase: "open" | "sending" | "closed" | "done";
  /** A try's answer got lost, and nothing certain has come since. */
  lost: boolean;
  said: Said | null;
  marked: Need[];
  end: End | null;
};

export type Step =
  | { do: "type"; field: DetailField; value: string }
  | { do: "read"; on: boolean }
  | { do: "tick"; index: number; on: boolean }
  | { do: "cover"; answer: "yes" | "no" }
  | { do: "draw"; strokes: Strokes }
  | { do: "language"; language: Language }
  /** Sign was pressed with something missing: mark it. */
  | { do: "check" }
  | { do: "send" }
  | { do: "answer"; answer: SignAnswer };

export const textsOf = (state: Pick<PageState, "offer" | "language">): LanguageTexts =>
  state.offer.terms.texts[state.language]!;

/** Everything but the details, empty for these terms. */
const unanswered = (offer: Offer, language: Language) => ({
  offer,
  language,
  read: false,
  ticks: offer.terms.texts[language]!.ticks.map(() => false),
  cover: null,
  strokes: [],
  marked: [],
});

export function openPage(offer: Offer, customer: Partial<Record<DetailField, string | null>>): PageState {
  return {
    ...unanswered(offer, offer.terms.language),
    details: Object.fromEntries(detailFields.map((field) => [field, customer[field] ?? ""])) as Details,
    touched: false,
    phase: "open",
    lost: false,
    said: null,
    end: null,
  };
}

/** Is the cover question asked? Not when these terms have none, nor when cover is on the order. */
export const asksCover = (state: PageState) => textsOf(state).question !== null && !state.offer.order.cover;

/** What is missing or wrong, in the page's order. */
export function needs(state: PageState): Need[] {
  const found: Need[] = [];
  const missing = (at: Place) => found.push({ at, why: "missing" });
  if (textsOf(state).notice !== null && !state.read) missing("read");
  for (const field of detailFields) {
    const problem = detailProblem(field, state.details[field]);
    if (problem) found.push({ at: field, ...problem });
  }
  state.ticks.forEach((on, i) => on || missing(`tick${i}`));
  if (asksCover(state) && state.cover === null) missing("cover");
  const drawn = strokesProblem(state.strokes);
  if (drawn) found.push({ at: "signature", why: drawn });
  return found;
}

/** What is on the page, as Sign sends it. */
export const signedPart = (state: PageState, key: string) => ({
  key,
  version: state.offer.terms.version,
  language: state.language,
  order_hash: state.offer.order_hash,
  cover: asksCover(state) ? state.cover : null,
  ticks: state.ticks,
  details: state.details,
  strokes: state.strokes,
});

export const requestOf = (state: PageState, orderId: string, key: string) => ({
  order_id: orderId,
  ...signedPart(state, key),
});

function answered(state: PageState, answer: SignAnswer): PageState {
  switch (answer.kind) {
    case "signed":
    case "order_changed":
    case "hold_expired":
    case "key_used":
    case "over":
      return { ...openPage(state.offer, {}), language: state.language, phase: "done", end: answer };
    case "terms_changed":
      return {
        ...state,
        ...unanswered(answer.offer, answer.offer.terms.texts[state.language] ? state.language : answer.offer.terms.language),
        phase: "open",
        lost: false,
        said: answer.kind,
      };
    case "invalid": {
      const { kind, ...need } = answer;
      return { ...state, phase: "open", lost: false, said: kind, marked: [need] };
    }
    case "unknown":
      return { ...state, phase: "closed", lost: true, said: answer.kind };
    default:
      return { ...state, phase: state.lost ? "closed" : "open", said: answer.kind };
  }
}

export function step(state: PageState, action: Step): PageState {
  if (action.do === "answer") return state.phase === "sending" ? answered(state, action.answer) : state;
  if (action.do === "send")
    return state.phase === "open" || state.phase === "closed"
      ? { ...state, phase: "sending", said: null, marked: [] }
      : state;
  if (state.phase !== "open") return state;
  /** A change at one place: its mark goes, and the signature with it. */
  const changed = (at: Place, change: Partial<PageState>): PageState => ({
    ...state,
    strokes: [],
    ...change,
    touched: true,
    said: null,
    marked: state.marked.filter((need) => need.at !== at),
  });
  switch (action.do) {
    case "type":
      return changed(action.field, { details: { ...state.details, [action.field]: action.value } });
    case "read":
      return changed("read", { read: action.on });
    case "tick":
      return changed(`tick${action.index}`, {
        ticks: state.ticks.map((on, i) => (i === action.index ? action.on : on)),
      });
    case "cover":
      return changed("cover", { cover: action.answer });
    case "draw":
      return changed("signature", { strokes: action.strokes });
    case "language":
      return action.language === state.language || !state.offer.terms.texts[action.language]
        ? state
        : { ...state, ...unanswered(state.offer, action.language), said: null };
    case "check":
      return { ...state, said: null, marked: needs(state) };
  }
}
