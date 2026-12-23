"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import {
  recordCashEntry,
  reopenDay,
  voidCashEntry,
} from "@/app/[tenant]/cash/actions";
import { Field, describedBy, inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  amountText,
  collectHints,
  collectMeaning,
  collectedToday,
  readAmount,
  type CashPreview,
} from "@/lib/cash-close";
import { minorExponent } from "@/lib/money";
import type { Entry, RecordAnswer } from "@/lib/cash-requests";
import type { CashAnswer } from "@/lib/cash-save";
import type { Person } from "@/lib/cash-view";
import { answered } from "@/lib/no-answer";
import type { Role } from "@/lib/roles";
import {
  Hint,
  Problem,
  bigButton,
  bigInput,
  useCashText,
  useRefusal,
  useWho,
} from "./bits";
import { useSettling } from "./settle";

const LOST = { ok: false as const, reason: "no_answer" };

/** "1250.50" in baht, "1250" in yen: how an amount may be typed. */
export function amountExample(currency: string) {
  const e = minorExponent(currency);
  return amountText(
    e > 0 ? 1250 * 10 ** e + 5 * 10 ** (e - 1) : 1250,
    currency,
  );
}

/** A large amount box; the phone shows its number pad. */
export function AmountInput({
  id,
  label,
  help,
  error,
  value,
  currency,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  error?: string;
  value: string;
  currency: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field id={id} label={label} help={help} error={error}>
      <input
        id={id}
        inputMode={minorExponent(currency) > 0 ? "decimal" : "numeric"}
        autoComplete="off"
        enterKeyHint="next"
        className={bigInput}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { help, error })}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // The number pad's "next" never records money by itself.
          if (e.key === "Enter") e.preventDefault();
        }}
      />
    </Field>
  );
}

function PersonSelect({
  id,
  label,
  value,
  me,
  people,
  error,
  choose,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  me: string;
  people: Person[];
  error?: string;
  choose?: boolean;
  onChange: (id: string) => void;
}) {
  const t = useTranslations("Cash.form");
  return (
    <Field id={id} label={label} error={error}>
      <select
        id={id}
        className={inputClass}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { error })}
        onChange={(e) => onChange(e.target.value)}
      >
        {choose && <option value="">{t("choose")}</option>}
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.id === me ? t("me", { name: p.name }) : p.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function Buttons({
  pending,
  label,
  onClose,
  destructive,
}: {
  pending: boolean;
  label: string;
  onClose: () => void;
  destructive?: boolean;
}) {
  const t = useTranslations("Cash.form");
  const tBack = useTranslations("OrderActions");
  return (
    <div className="space-y-2 pt-1">
      <Button
        type="submit"
        className={bigButton}
        variant={destructive ? "destructive" : "default"}
        disabled={pending}
        focusableWhenDisabled
      >
        {pending ? t("working") : label}
      </Button>
      <Button
        type="button"
        variant="outline"
        className={bigButton}
        onClick={onClose}
      >
        {tBack("back")}
      </Button>
    </div>
  );
}

/**
 * Sends once at a time, with the one key this opened form was given: a
 * second tap, or a try after no answer, is the same request.
 */
function useSend<A>(send: () => Promise<A>, onAnswer: (answer: A) => void) {
  const [pending, start] = useTransition();
  const busy = useRef(false);
  return {
    pending,
    send: () => {
      if (busy.current) return;
      busy.current = true;
      start(async () => {
        try {
          onAnswer(await send());
        } finally {
          busy.current = false;
        }
      });
    },
  };
}

function useAmount(currency: string, initial = "") {
  const t = useTranslations("Cash.problem");
  const [text, setText] = useState(initial);
  const amount = readAmount(text, currency);
  const problem =
    amount === "invalid"
      ? t("invalid", { example: amountExample(currency) })
      : amount === null || amount === 0
        ? t("aboveZero")
        : undefined;
  return {
    text,
    setText,
    amount: typeof amount === "number" ? amount : null,
    problem,
  };
}

/** Money taken to pay for something is one entry, never two. */
function OneEntry() {
  const t = useTranslations("Cash.form");
  return <p className="text-sm text-muted-foreground">{t("oneEntry")}</p>;
}

const focus = (id: string) => document.getElementById(id)?.focus();

type EntryForm = {
  slug: string;
  locationId: string;
  me: string;
  people: Person[];
  onClose: () => void;
  onDone: (answer: RecordAnswer) => void;
};

export function CollectForm({
  slug,
  locationId,
  preview,
  role,
  me,
  people,
  onClose,
  onDone,
  initialAmount = "",
}: EntryForm & { preview: CashPreview; role: Role; initialAmount?: string }) {
  const t = useTranslations("Cash");
  const refusal = useRefusal();
  const id = useId();
  const { currency } = preview;
  const { money, day, time } = useCashText(currency, preview.timezone);
  const who = useWho(people);
  const collected = collectedToday(preview);
  const [key] = useState(() => crypto.randomUUID());
  const amount = useAmount(currency, initialAmount);
  // Staff mostly record what the owner took: they say who.
  const [by, setBy] = useState(role === "staff" ? "" : me);
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const hints = collectHints(preview, amount.amount, role);
  const settling = useSettling(collectMeaning(preview));
  const { pending, send } = useSend<RecordAnswer>(
    () => {
      const entry: Entry = {
        kind: "collection",
        asked: hints.closedToday !== null,
        shown: collected.map((r) => r.id),
        request: {
          location_id: locationId,
          amount: amount.amount,
          collected_by: by,
          note: note.trim() || null,
          idempotency_key: key,
        },
      };
      return answered(() => recordCashEntry(slug, entry), LOST);
    },
    (answer) => {
      setProblem(answer.ok ? null : answer.reason);
      onDone(answer);
    },
  );
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (settling()) return;
        setTried(true);
        if (amount.problem) return focus(`${id}-amount`);
        if (!by) return focus(`${id}-by`);
        send();
      }}
    >
      <OneEntry />
      {collected.length > 0 && (
        <div
          role="status"
          data-testid="collected-today"
          className="rounded-md border p-3 text-sm"
        >
          <p className="font-medium">{t("form.collectedToday")}</p>
          <ul className="divide-y">
            {collected.map((r) => (
              <li key={r.id} className="py-2 [overflow-wrap:anywhere]">
                <span className="font-medium tabular-nums">
                  {money(-r.amount)}
                </span>{" "}
                {t("form.collectedRow", {
                  taker: who(r.collected_by ?? ""),
                  time: time(r.at),
                  recorder: who(r.who ?? ""),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {hints.closedToday && (
        <Hint>
          <p className="font-medium">{t("hint.closedAsk")}</p>
          <p>
            {t(
              hints.closedToday === "reopen"
                ? "hint.closedReopen"
                : "hint.closedStaff",
            )}
          </p>
        </Hint>
      )}
      <AmountInput
        id={`${id}-amount`}
        label={t("form.amount")}
        help={t("form.dated")}
        currency={currency}
        value={amount.text}
        error={tried ? amount.problem : undefined}
        onChange={amount.setText}
      />
      {hints.over !== null && (
        <Hint>
          <p>{t("hint.over", { amount: money(hints.over) })}</p>
        </Hint>
      )}
      <PersonSelect
        id={`${id}-by`}
        label={t("form.collectedBy")}
        value={by}
        me={me}
        people={people}
        choose={role === "staff"}
        error={tried && !by ? t("problem.person") : undefined}
        onChange={setBy}
      />
      <Field
        id={`${id}-note`}
        label={t("form.collectNote")}
        help={t("form.collectNoteHelp")}
      >
        <input
          id={`${id}-note`}
          className={inputClass}
          maxLength={500}
          value={note}
          aria-describedby={describedBy(`${id}-note`, { help: true })}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      {hints.dayPassed && (
        <p className="text-sm text-muted-foreground">
          {t("hint.dayPassed", { day: day(hints.dayPassed) })}
        </p>
      )}
      {problem && <Problem>{refusal(problem)}</Problem>}
      <Buttons
        pending={pending}
        label={t(hints.closedToday ? "hint.closedConfirm" : "form.record")}
        onClose={onClose}
      />
    </form>
  );
}

const categories = [
  "fuel",
  "parts",
  "supplies",
  "repair",
  "delivery",
  "other",
] as const;

export function ExpenseForm({
  slug,
  locationId,
  currency,
  me,
  people,
  onClose,
  onDone,
}: EntryForm & { currency: string }) {
  const t = useTranslations("Cash");
  const refusal = useRefusal();
  const id = useId();
  const [key] = useState(() => crypto.randomUUID());
  const amount = useAmount(currency);
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [by, setBy] = useState(me);
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = !description.trim();
  const { pending, send } = useSend<RecordAnswer>(
    () =>
      answered(
        () =>
          recordCashEntry(slug, {
            kind: "expense",
            request: {
              location_id: locationId,
              amount: amount.amount,
              category,
              description: description.trim(),
              paid_by: by,
              idempotency_key: key,
            },
          }),
        LOST,
      ),
    (answer) => {
      setProblem(answer.ok ? null : answer.reason);
      onDone(answer);
    },
  );
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (amount.problem) return focus(`${id}-amount`);
        if (!category) return focus(`${id}-category`);
        if (missing) return focus(`${id}-what`);
        send();
      }}
    >
      <OneEntry />
      <AmountInput
        id={`${id}-amount`}
        label={t("form.amount")}
        help={t("form.dated")}
        currency={currency}
        value={amount.text}
        error={tried ? amount.problem : undefined}
        onChange={amount.setText}
      />
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">
          {t("form.category")}
        </legend>
        <div className="grid grid-cols-3 gap-2">
          {categories.map((c, i) => (
            <label
              key={c}
              className="flex min-h-11 items-center justify-center rounded-md border px-2 text-center text-sm has-checked:border-primary has-checked:bg-highlight has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <input
                type="radio"
                id={i === 0 ? `${id}-category` : undefined}
                name={`${id}-category`}
                value={c}
                checked={category === c}
                className="sr-only"
                onChange={() => setCategory(c)}
              />
              {t(`category.${c}`)}
            </label>
          ))}
        </div>
        {tried && !category && (
          <p role="alert" className="mt-1.5 text-sm text-destructive">
            {t("problem.category")}
          </p>
        )}
      </fieldset>
      <Field
        id={`${id}-what`}
        label={t("form.description")}
        error={tried && missing ? t("problem.text") : undefined}
      >
        <input
          id={`${id}-what`}
          className={inputClass}
          maxLength={500}
          value={description}
          aria-invalid={tried && missing ? true : undefined}
          aria-describedby={describedBy(`${id}-what`, {
            error: tried && missing,
          })}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <PersonSelect
        id={`${id}-by`}
        label={t("form.paidBy")}
        value={by}
        me={me}
        people={people}
        onChange={setBy}
      />
      {problem && <Problem>{refusal(problem)}</Problem>}
      <Buttons pending={pending} label={t("form.record")} onClose={onClose} />
    </form>
  );
}

/** Void an entry, or reopen today's close: both need a reason. */
export function ReasonForm({
  slug,
  what,
  onClose,
  onDone,
}: {
  slug: string;
  what: { kind: "expense" | "collection" | "reopen"; id: string };
  onClose: () => void;
  onDone: (answer: CashAnswer) => void;
}) {
  const t = useTranslations("Cash");
  const refusal = useRefusal();
  const id = useId();
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = tried && !reason.trim();
  const { kind } = what;
  const { pending, send } = useSend<CashAnswer>(
    () =>
      answered(
        () =>
          kind === "reopen"
            ? reopenDay(slug, what.id, reason.trim())
            : voidCashEntry(slug, kind, what.id, reason.trim()),
        LOST,
      ),
    (answer) => {
      setProblem(answer.ok ? null : answer.reason);
      onDone(answer);
    },
  );
  const reopen = kind === "reopen";
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!reason.trim()) return focus(`${id}-reason`);
        send();
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(reopen ? "form.reopenHelp" : "form.voidHelp")}
      </p>
      <Field
        id={`${id}-reason`}
        label={t(reopen ? "form.reopenReason" : "form.voidReason")}
        error={missing ? t("problem.text") : undefined}
      >
        <input
          id={`${id}-reason`}
          className={inputClass}
          maxLength={500}
          value={reason}
          aria-invalid={missing || undefined}
          aria-describedby={describedBy(`${id}-reason`, { error: missing })}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {problem && <Problem>{refusal(problem)}</Problem>}
      <Buttons
        pending={pending}
        label={t(reopen ? "form.reopenConfirm" : "form.voidConfirm")}
        onClose={onClose}
        destructive
      />
    </form>
  );
}
