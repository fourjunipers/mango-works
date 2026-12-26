"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { closeDay } from "@/app/[tenant]/cash/actions";
import { Field, describedBy, inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  afterAnswer,
  closeMeaning,
  closeRequest,
  floatFlag,
  lineKeys,
  openClose,
  outgoing,
  readClose,
  shownLines,
  takenOutAsk,
  typeInto,
  type CashPreview,
  type CloseField,
  type CloseState,
} from "@/lib/cash-close";
import type { CashAnswer } from "@/lib/cash-save";
import type { Person } from "@/lib/cash-view";
import { answered } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import {
  Hint,
  Line,
  Problem,
  bigButton,
  useCashText,
  useRefusal,
  useWho,
} from "./bits";
import { AmountInput, amountExample } from "./entry-forms";
import { Movements } from "./movements";
import { useSettling } from "./settle";

const fieldId = (field: CloseField) => `close-${field}`;
const order: CloseField[] = ["float", "drawer", "before", "takenNow", "note"];

/**
 * The count and the close. The date is the shop's own today, shown and not
 * chosen; close_cash() works every figure out again and is the judge. What
 * was typed survives every refusal, with the one key of this opened form.
 */
export function CloseForm({
  slug,
  placeId,
  preview,
  people,
}: {
  slug: string;
  placeId: string;
  preview: CashPreview;
  people: Person[];
}) {
  const router = useRouter();
  const [state, setState] = useState(() =>
    openClose(preview, crypto.randomUUID()),
  );
  const [tried, setTried] = useState(false);
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const settling = useSettling(closeMeaning(state));
  return (
    <CloseView
      slug={slug}
      timezone={preview.timezone}
      state={state}
      tried={tried}
      pending={pending}
      people={people}
      onType={(field, value) => setState((s) => typeInto(s, field, value))}
      onSubmit={() => {
        if (settling()) return;
        setTried(true);
        const request = closeRequest(state, placeId);
        if (!request) {
          const { problems } = readClose(state);
          const first = order.find((f) => problems[f]);
          if (first) document.getElementById(fieldId(first))?.focus();
          return;
        }
        if (busy.current) return;
        busy.current = true;
        start(async () => {
          try {
            const answer = await answered<CashAnswer>(
              () => closeDay(slug, request),
              { ok: false, reason: "no_answer" },
            );
            if (answer.ok)
              router.push(`/${slug}/cash/closes/${String(answer.close_id)}`);
            else setState((s) => afterAnswer(s, answer));
          } finally {
            busy.current = false;
          }
        });
      }}
    />
  );
}

/** The form at any moment: drawn from its state alone. */
export function CloseView({
  slug,
  timezone,
  state,
  tried,
  pending,
  people,
  onType,
  onSubmit,
}: {
  slug: string;
  timezone: string;
  state: CloseState;
  tried: boolean;
  pending: boolean;
  people: Person[];
  onType: (field: CloseField, value: string) => void;
  onSubmit: () => void;
}) {
  const t = useTranslations("Cash");
  const { currency, seen, typed } = state;
  const { money, day, time, difference } = useCashText(currency, timezone);
  const refusal = useRefusal();
  const who = useWho(people);
  const read = readClose(state);
  const flag = floatFlag(state);
  const ask = takenOutAsk(state);
  const { problems } = read;

  const error = (field: CloseField) => {
    const problem = problems[field];
    if (!problem) return undefined;
    // Too much is said at once; the rest only once "Close" was tried.
    if (problem === "tooMuch")
      return field === "before"
        ? t("problem.beforeTooMuch", { amount: money(seen.removed_before) })
        : t("problem.takenTooMuch");
    if (!tried) return undefined;
    if (problem === "needed") return t("problem.note");
    if (problem === "invalid")
      return t("problem.invalid", { example: amountExample(currency) });
    return t("problem.required");
  };
  const amount = (
    field: Exclude<CloseField, "note">,
    label: string,
    help?: string,
  ) => (
    <AmountInput
      id={fieldId(field)}
      label={label}
      help={help}
      error={error(field)}
      currency={currency}
      value={typed[field]}
      onChange={(value) => onType(field, value)}
    />
  );
  const floatHelp =
    state.carried !== null
      ? t("close.floatLeft", {
          day: state.carriedFrom ? day(state.carriedFrom) : "",
        })
      : t(state.reopened === null ? "close.firstFloat" : "close.floatReopened");
  const lines = {
    ...shownLines(seen, state.undone),
    removed_before: seen.removed_before,
  };
  const before = state.was && {
    ...shownLines(state.was, state.undoneWas),
    removed_before: state.was.removed_before,
  };
  const changed = before
    ? ([...lineKeys, "removed_before"] as const).filter(
        (key) => before[key] !== lines[key],
      )
    : [];
  const signed = (key: keyof typeof lines, minor: number) =>
    money(outgoing.includes(key) && minor !== 0 ? -minor : minor);

  return (
    <form
      noValidate
      className="mx-auto max-w-xl space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <section className="rounded-lg border bg-card p-4">
        {amount("float", t("lines.float"), floatHelp)}
        {flag && (
          <div className="mt-2">
            <Hint>
              <p>
                {t(
                  state.carried !== null
                    ? flag.by < 0
                      ? "close.floatLess"
                      : "close.floatMore"
                    : flag.by < 0
                      ? "close.reopenedLess"
                      : "close.reopenedMore",
                  { amount: money(Math.abs(flag.by)) },
                )}
              </p>
            </Hint>
          </div>
        )}
        {before && (
          <table
            data-testid="figures-changed"
            className="mt-3 w-full rounded-md border border-highlight-border bg-highlight text-sm text-highlight-foreground"
          >
            <thead>
              <tr>
                <td className="p-2" />
                <th scope="col" className="p-2 text-right font-medium">
                  {t("close.before_figure")}
                </th>
                <th scope="col" className="p-2 text-right font-medium">
                  {t("close.now_figure")}
                </th>
              </tr>
            </thead>
            <tbody>
              {changed.map((key) => (
                <tr key={key}>
                  <th scope="row" className="p-2 text-left font-normal">
                    {t(`lines.${key}`)}
                  </th>
                  <td className="p-2 text-right tabular-nums">
                    {signed(key, before[key])}
                  </td>
                  <td className="p-2 text-right font-semibold tabular-nums">
                    {signed(key, lines[key])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="mt-3">
          <Movements
            figures={seen}
            groups={[]}
            undone={state.undone}
            slug={slug}
            currency={currency}
            timezone={timezone}
            people={people}
            details={{}}
          />
          <Line
            strong
            className="border-t"
            label={t("lines.expected")}
            value={read.expected === null ? "–" : money(read.expected)}
          />
        </div>
      </section>

      <section className="space-y-4 rounded-lg border bg-card p-4">
        {amount("drawer", t("close.count"), t("close.countHelp"))}
        {seen.removed_before > 0 && (
          <>
            {amount("before", t("close.before"), t("close.beforeHelp"))}
            {read.counted !== null && (
              <Line label={t("close.countedAll")} value={money(read.counted)} />
            )}
          </>
        )}
        <p
          role="status"
          data-testid="difference"
          className={cn(
            "rounded-md bg-muted p-3 text-lg font-semibold",
            read.difference === null &&
              "text-sm font-normal text-muted-foreground",
            read.difference === 0 && "bg-leaf-soft text-leaf",
            read.difference !== null &&
              read.difference !== 0 &&
              "bg-highlight text-highlight-foreground",
          )}
        >
          {read.difference === null
            ? t("close.typeCount")
            : difference(read.difference)}
        </p>
        <Field
          id={fieldId("note")}
          label={t(read.noteNeeded ? "close.note" : "close.noteOptional")}
          help={read.noteNeeded ? t("close.noteHelp") : undefined}
          error={error("note")}
        >
          <textarea
            id={fieldId("note")}
            className={cn(inputClass, "h-auto min-h-20 py-2")}
            maxLength={2000}
            value={typed.note}
            required={read.noteNeeded}
            aria-invalid={error("note") ? true : undefined}
            aria-describedby={describedBy(fieldId("note"), {
              help: read.noteNeeded,
              error: error("note"),
            })}
            onChange={(e) => onType("note", e.target.value)}
          />
        </Field>
      </section>

      <section className="space-y-3 rounded-lg border bg-card p-4">
        {amount("takenNow", t("close.takenNow"), t("close.takenNowHelp"))}
        {ask !== null && (
          <Hint>
            <p>{t("hint.takenOut", { amount: money(ask) })}</p>
          </Hint>
        )}
        <Line
          strong
          label={t("lines.nextFloat")}
          value={read.nextFloat === null ? "–" : money(read.nextFloat)}
        />
      </section>

      {state.problem && (
        <Problem>
          {state.problem === "already_closed" && state.closed
            ? t("refusal.alreadyClosedBy", {
                time: time(state.closed.at),
                who: who(state.closed.by),
              })
            : refusal(state.problem, day(state.date))}
        </Problem>
      )}
      <Button
        type="submit"
        className={cn(bigButton, "h-14")}
        disabled={pending}
        focusableWhenDisabled
      >
        {pending
          ? t("form.working")
          : t(ask !== null ? "hint.takenOutConfirm" : "close.submit")}
      </Button>
    </form>
  );
}
