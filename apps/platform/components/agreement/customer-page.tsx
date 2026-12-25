"use client";

import { useEffect, useId, useReducer, useRef, useState, type ReactNode } from "react";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { Need, Place, SignAnswer } from "@/lib/agreement/answer";
import { detailFields, detailLimits, type DetailField } from "@/lib/agreement/details";
import type { Language } from "@/lib/agreement/form";
import { letterName } from "@/lib/agreement/letters";
import type { Offer } from "@/lib/agreement/offer";
import { asksCover, needs, openPage, step, textsOf, type PageState, type Step } from "@/lib/agreement/page-state";
import { day, vehicles, shopNow } from "@/lib/agreement/show";
import { fill, words } from "@/lib/agreement/words/v2";
import { cn } from "@/lib/utils";
import { AgreementText } from "./agreement-text";
import { Fact, Part, RentalPart, SheetHead, Totals } from "./sheet-parts";
import { SignatureDialog, SignatureImage } from "./signature";

export type End = NonNullable<PageState["end"]>;
export type CustomerPageProps = {
  offer: Offer;
  /** What the shop knows of the customer: to fill the page in, never signed as such. */
  customer: Partial<Record<DetailField, string | null>>;
  /** The countries, named by the server in each language of the terms. */
  countries: Partial<Record<Language, { value: string; label: string }[]>>;
  /** The AgreementPage messages in each language of the terms. */
  messages: Partial<Record<Language, Record<string, unknown>>>;
  /** Now, by the server's clock: the date shown is the shop's, not the device's. */
  nowIso: string;
  /** Sends what is on the page; the answer as understood (lib/agreement/answer.ts). */
  onSign: (state: PageState) => Promise<SignAnswer>;
  /** What stands there when it is over: the page itself is gone by then. */
  ending: (end: End) => ReactNode;
  /** Under "the sign-in has ended". */
  signInAgain: ReactNode;
};

const languageNames: Record<Language, string> = { en: "English", th: "ไทย" };
const idOf = (at: Place) => `at-${at}`;
const focusOn = (id: string) => {
  const element = document.getElementById(id);
  element?.scrollIntoView({ block: "center" });
  element?.focus({ preventScroll: true });
};

/**
 * The page a customer reads, fills in and signs, in the order of the paper
 * form. It knows nothing of who gave it: where Sign goes, what is known
 * already and the closing words come from outside, so the link to a
 * customer's own phone can bring its own later.
 *
 * All its words are in the language of the terms, whatever the device is set
 * to. What is typed lives here only: never on the device, never in the
 * address, and gone when the page is left, signed, or brought back out of
 * the browser's memory. There is no link on it.
 */
export function CustomerPage(props: CustomerPageProps) {
  const [state, dispatch] = useReducer(step, props, ({ offer, customer }) => openPage(offer, customer));
  const [gone, setGone] = useState(false);
  const leaving = useRef(false);

  const loses = state.touched && state.phase !== "done";
  useEffect(() => {
    if (!loses) return;
    const ask = (event: BeforeUnloadEvent) => {
      if (!leaving.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [loses]);
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      leaving.current = true;
      setGone(true);
      window.location.reload();
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  if (gone) return null;
  return (
    <NextIntlClientProvider
      locale={state.language}
      timeZone={state.offer.order.time_zone}
      messages={{ AgreementPage: props.messages[state.language] } as never}
    >
      <div lang={state.language} data-testid="agreement-page" className="mx-auto min-h-svh w-full max-w-[720px] px-3 py-6 text-base sm:px-6">
        {state.end ? props.ending(state.end) : <Sheet {...props} state={state} dispatch={dispatch} />}
      </div>
    </NextIntlClientProvider>
  );
}

const input =
  "min-h-12 w-full rounded-lg border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 aria-invalid:border-destructive";

function Sheet({
  state,
  dispatch,
  countries,
  nowIso,
  onSign,
  signInAgain,
}: CustomerPageProps & { state: PageState; dispatch: (action: Step) => void }) {
  const t = useTranslations("AgreementPage");
  const [drawing, setDrawing] = useState(false);
  const sending = useRef(false);
  const now = useShopNow(nowIso, state.phase === "open");
  const { offer, language, details, phase, said, lost } = state;
  const { order, terms } = offer;
  const w = words[language];
  const texts = textsOf(state);
  const locked = phase !== "open";
  const signed = state.strokes.length > 0;
  const written = (["en", "th"] as const).filter((one) => terms.texts[one]);

  // An answer takes the eye, and the screen reader, to what it is about.
  const marked = state.marked[0]?.at;
  useEffect(() => {
    if (said === "invalid" && marked) focusOn(idOf(marked));
    else if (said) focusOn("agreement-said");
  }, [said, marked, phase]);

  const sign = async () => {
    if (sending.current) return;
    if (phase === "open") {
      const missing = needs(state);
      if (missing.length > 0) {
        dispatch({ do: "check" });
        return focusOn(idOf(missing[0]!.at));
      }
    }
    sending.current = true;
    dispatch({ do: "send" });
    const answer = await onSign(state);
    sending.current = false;
    dispatch({ do: "answer", answer });
  };

  const markOf = (at: Place) => state.marked.find((need) => need.at === at);
  const problemAt = (at: Place) => {
    const need = markOf(at);
    return {
      invalid: need ? true : undefined,
      described: need ? `${idOf(at)}-problem` : undefined,
      line: need && (
        <p id={`${idOf(at)}-problem`} data-testid={`problem-${at}`} className="mt-1 text-sm text-destructive">
          <Problem need={need} />
        </p>
      ),
    };
  };
  const type = (field: DetailField) => (event: { target: { value: string } }) =>
    dispatch({ do: "type", field, value: event.target.value });

  const read = problemAt("read");
  const cover = problemAt("cover");
  const drawn = problemAt("signature");
  return (
    <form
      autoComplete="off"
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void sign();
      }}
    >
      {written.length > 1 && (
        <div role="group" aria-label={t("language")} className="flex justify-end gap-2">
          {written.map((one) => (
            <Button
              key={one}
              type="button"
              lang={one}
              variant={one === language ? "default" : "outline"}
              aria-pressed={one === language}
              disabled={locked}
              className="h-11 px-4 text-base"
              onClick={() => dispatch({ do: "language", language: one })}
            >
              {languageNames[one]}
            </Button>
          ))}
        </div>
      )}
      <SheetHead order={order} language={language} />

      <Part title={w.details}>
        {texts.notice !== null && (
          <div className="mb-5 rounded-lg border p-3">
            <h3 className="font-semibold">{w.notice}</h3>
            <Notice key={`${terms.version}-${language}`} text={texts.notice} />
            <Tick
              id={idOf("read")}
              checked={state.read}
              disabled={locked}
              invalid={read.invalid}
              described={read.described}
              onChange={(on) => dispatch({ do: "read", on })}
            >
              {w.read}
            </Tick>
            {read.line}
          </div>
        )}
        <div className="space-y-4">
          {detailFields.map((field) => {
            const problem = problemAt(field);
            const shared = {
              id: idOf(field),
              value: details[field],
              disabled: locked,
              autoComplete: "off",
              "aria-invalid": problem.invalid,
              "aria-describedby": problem.described,
              onChange: type(field),
            };
            return (
              <div key={field}>
                <label htmlFor={shared.id} className="mb-1 block font-medium">
                  {w[field]}
                  {(field === "email" || field === "address") && (
                    <span className="font-normal text-muted-foreground"> ({t("optional")})</span>
                  )}
                </label>
                {field === "nationality" ? (
                  <select {...shared} className={input}>
                    <option value="">{t("chooseCountry")}</option>
                    {countries[language]?.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                ) : field === "address" ? (
                  <textarea {...shared} rows={3} className={input} />
                ) : (
                  <input
                    {...shared}
                    type={field === "phone" ? "tel" : field === "email" ? "email" : "text"}
                    autoCapitalize={field === "name" ? "words" : "none"}
                    autoCorrect="off"
                    spellCheck={false}
                    className={input}
                  />
                )}
                {problem.line}
              </div>
            );
          })}
        </div>
      </Part>

      <RentalPart order={order} language={language}>
        <p className="mt-4 text-sm font-medium">{t("notRight")}</p>
      </RentalPart>

      {said === "terms_changed" && (
        <p
          id="agreement-said"
          role="alert"
          tabIndex={-1}
          className="rounded-lg border border-highlight-border bg-highlight p-4 font-medium text-highlight-foreground"
        >
          {t("said.termsChanged")}
        </p>
      )}
      <Part title={w.terms}>
        <div data-testid="agreement-terms">
          <AgreementText text={texts.terms} />
        </div>
      </Part>

      {texts.ticks.length > 0 && (
        <Part title={w.ticks}>
          <div className="space-y-2">
            {texts.ticks.map((sentence, i) => {
              const problem = problemAt(`tick${i}`);
              return (
                <div key={i}>
                  <Tick
                    id={idOf(`tick${i}`)}
                    checked={state.ticks[i]!}
                    disabled={locked}
                    invalid={problem.invalid}
                    described={problem.described}
                    onChange={(on) => dispatch({ do: "tick", index: i, on })}
                  >
                    {sentence}
                  </Tick>
                  {problem.line}
                </div>
              );
            })}
          </div>
        </Part>
      )}

      {asksCover(state) ? (
        <Part title={w.cover}>
          <fieldset
            id={idOf("cover")}
            tabIndex={-1}
            disabled={locked}
            aria-describedby={cover.described}
            className="min-w-0 outline-none"
          >
            <legend className="mb-3 font-medium wrap-anywhere">{texts.question!.ask}</legend>
            <div className="space-y-2">
              {(["yes", "no"] as const).map((answer) => (
                <label
                  key={answer}
                  className={cn(
                    "flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border p-3",
                    state.cover === answer && "border-primary bg-accent",
                  )}
                >
                  <input
                    type="radio"
                    name="cover"
                    className="size-5 shrink-0 accent-primary"
                    checked={state.cover === answer}
                    onChange={() => dispatch({ do: "cover", answer })}
                  />
                  <span className="min-w-0 wrap-anywhere">{texts.question![answer]}</span>
                </label>
              ))}
            </div>
            {cover.line}
          </fieldset>
          {vehicles(order) > 1 && (
            <p data-testid="cover-vehicles" className="mt-3 text-sm">
              {fill(w.coverVehicles, { count: vehicles(order) })}
            </p>
          )}
        </Part>
      ) : (
        order.cover && (
          <Part title={w.cover}>
            <p data-testid="cover-on-order">{w.coverOnOrder}</p>
          </Part>
        )
      )}

      <Part title={w.sign}>
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          <Fact label={w.date}>
            <span data-testid="agreement-today">{day(now, order.time_zone, language)}</span>
          </Fact>
          <Fact label={w.name}>{details.name.trim() || "–"}</Fact>
        </dl>
        <div className="mt-4">
          <Totals order={order} language={language} />
          {asksCover(state) && <p className="mt-1 text-sm">{w.answerTotal}</p>}
        </div>
        <p className="mt-5 mb-1 font-medium">{w.signature}</p>
        <button
          type="button"
          id={idOf("signature")}
          data-testid="open-signature"
          disabled={locked}
          aria-describedby={drawn.described}
          onClick={() => setDrawing(true)}
          className={cn(
            "block min-h-28 w-full rounded-lg border-2 border-dashed border-input bg-background p-2 text-center outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
            drawn.invalid && "border-destructive",
          )}
        >
          {signed && <SignatureImage strokes={state.strokes} label={w.signature} className="mx-auto max-w-md" />}
          <span className={cn("text-primary-text", signed ? "text-sm" : "text-lg font-medium")}>
            {t(signed ? "signAgain" : "tapToSign")}
          </span>
        </button>
        {drawn.line}
      </Part>
      {drawing && (
        <SignatureDialog
          strokes={state.strokes}
          onDone={(strokes) => dispatch({ do: "draw", strokes })}
          onClose={() => setDrawing(false)}
        />
      )}

      {said && said !== "terms_changed" && said !== "invalid" && (
        <div
          id="agreement-said"
          role="alert"
          tabIndex={-1}
          data-testid="agreement-said"
          data-said={lost ? "unknown" : said}
          className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4 outline-none"
        >
          {/* After a lost answer nothing but a sure one may say "not signed". */}
          {lost && <p className="font-medium">{t("said.unknown")}</p>}
          {said === "signed_out" ? (
            <>
              <p className="font-medium">{t("said.signedOut")}</p>
              <p className="text-sm">{t("said.signInHint")}</p>
              {signInAgain}
            </>
          ) : lost ? (
            said !== "unknown" && <p>{t("said.unknownStaff")}</p>
          ) : (
            <p className="font-medium">
              {said === "not_allowed"
                ? t("said.notAllowed")
                : said === "wrong_address"
                  ? t("said.wrongAddress")
                  : said === "try_again"
                    ? t("said.tryAgain")
                    : t("said.bad")}
            </p>
          )}
        </div>
      )}
      <Button type="submit" data-testid="agreement-sign" disabled={phase === "sending"} className="h-14 w-full text-lg">
        {phase === "sending" ? t("sending") : lost ? t("said.again") : t("sign")}
      </Button>
      <p role="status" className="sr-only">
        {phase === "sending" && t("sending")}
      </p>
    </form>
  );
}

/** The privacy notice: its first lines, and all of it at a press. */
function Notice({ text }: { text: string }) {
  const t = useTranslations("AgreementPage");
  const id = useId();
  const [all, setAll] = useState(false);
  const long = text.length > 280 || text.split("\n").length > 5;
  return (
    <div className="mt-2 mb-2">
      <div id={id} className={cn(long && !all && "max-h-28 overflow-hidden mask-b-from-60%")}>
        <AgreementText text={text} />
      </div>
      {long && (
        <Button
          type="button"
          variant="outline"
          aria-expanded={all}
          aria-controls={id}
          className="mt-2 h-11 text-base"
          onClick={() => setAll(!all)}
        >
          {t(all ? "showLess" : "readAll")}
        </Button>
      )}
    </div>
  );
}

function Tick({
  id,
  checked,
  disabled,
  invalid,
  described,
  onChange,
  children,
}: {
  id: string;
  checked: boolean;
  disabled: boolean;
  invalid?: boolean;
  described?: string;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center gap-3 py-1">
      <input
        type="checkbox"
        id={id}
        className="size-6 shrink-0 accent-primary"
        checked={checked}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={described}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </label>
  );
}

function Problem({ need }: { need: Need }) {
  const t = useTranslations("AgreementPage.problem");
  const { at, why } = need;
  if (at === "read" || at === "cover") return t(at);
  if (at === "signature") return t(why === "too_small" ? "tooSmall" : "signature");
  if (at.startsWith("tick")) return t("tick");
  const field = at as DetailField;
  switch (why) {
    case "missing":
      return t("detail");
    case "too_long":
      return t("tooLong", { most: detailLimits[field] });
    case "letters": {
      if (!need.letters?.length) return t("print");
      const letters = need.letters.map(letterName).join(" ");
      return t(field === "name" ? "lettersName" : "letters", { letters });
    }
    case "marks":
      return t("print");
    default:
      return t(field === "email" ? "email" : "form");
  }
}

/**
 * The time in the shop, going on while the page is open: the date beside the
 * signature is the day of Sign, which the database stores, also when the
 * page was opened the day before. It stops at Sign: what was signed under
 * stays as it was while the answer is on its way, or not known.
 */
function useShopNow(servedIso: string, runs: boolean): string {
  const [now, setNow] = useState(servedIso);
  const loadedAt = useRef<number | null>(null);
  useEffect(() => {
    loadedAt.current ??= Date.now();
    if (!runs) return;
    const tick = () => setNow(shopNow(servedIso, loadedAt.current!, Date.now()));
    const every = setInterval(tick, 1_000);
    // A tablet that slept: at once, not a second later.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(every);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [servedIso, runs]);
  return now;
}
