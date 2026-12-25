"use client";

import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { depositAfter, shareDeposit, type DepositMode } from "@/lib/deposit-rule";
import { moneyInputValue, parseMoney } from "@/lib/money";
import type { ActionResult } from "@/lib/order-calls";
import type { DepositPencil } from "@/lib/order-changes";
import { DepositSentence } from "./deposit-sentence";
import { AmountField, Footer } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { OrderSheet } from "./sheet";

/**
 * What the pencil sends: the choice, and what each bike then asks as it was
 * shown: its share of an own amount, or under "As set for the bikes" its own
 * deposit of today, also after a bike change.
 */
export type DepositChosen = {
  mode: DepositMode;
  amounts?: { rentalId: string; amount: number }[];
  key: string;
};

type Start = { mode: DepositMode; amount?: string };

type PencilT = ReturnType<typeof useTranslations<"OrderPage.depositRule.pencil">>;
/** A refusal in the window's own words; one it has no words for is said plainly. */
const refusalWords = (t: PencilT, reason: string) => {
  const key = `refusal.${reason}` as Parameters<PencilT>[0];
  return t.has(key) ? t(key) : t("refusal.other");
};

/**
 * What each bike asks under a choice, in the order of `pencil.bikes`: the
 * figures shown and sent. Null when none is named: "No deposit", an own
 * amount that is none yet, and "As set" where no bike has a deposit of its
 * own (a fixed amount per order, a percentage).
 */
export function pencilShares(
  pencil: DepositPencil,
  mode: DepositMode,
  amount: number | null,
): number[] | null {
  if (!pencil.ownOffered || mode === "none") return null;
  const own = pencil.bikes.map((b) => b.own);
  if (mode === "bikes") return own;
  return amount !== null && amount > 0 ? shareDeposit(amount, own) : null;
}

/**
 * The pencil's window (the deposit rule, plan 13.5, picture 13): each bike's
 * own deposit, an own amount, or no deposit. An own amount is shared over
 * the bikes on the order now, in proportion to each bike's own deposit, and
 * the shares shown are the ones stored. A refusal is said in the window,
 * which stays open.
 */
export function DepositPencilForm({
  pencil,
  start,
  refusal,
  currency,
  timeZone,
  pending,
  onClose,
  onConfirm,
}: {
  pencil: DepositPencil;
  /** What is chosen when it opens; the order's own choice when left out. */
  start?: Start;
  /** The reason of a refusal, to say in words. */
  refusal: string | null;
  currency: string;
  timeZone: string;
  pending: boolean;
  onClose: () => void;
  onConfirm: (chosen: DepositChosen) => void;
}) {
  const t = useTranslations("OrderPage.depositRule.pencil");
  const tM = useTranslations("OrderActions.money");
  const f = useOrderFormat(currency, timeZone);
  const offered: DepositMode[] = pencil.ownOffered ? ["bikes", "own", "none"] : ["bikes", "none"];
  const first = start?.mode ?? pencil.mode;
  const [mode, setMode] = useState<DepositMode>(offered.includes(first) ? first : "bikes");
  const [amount, setAmount] = useState(
    () => start?.amount ?? (pencil.mode === "own" ? moneyInputValue(pencil.asked, currency) : ""),
  );
  const [key] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, currency);
  const valid = mode !== "own" || (minor !== null && minor > 0);
  const shares = pencilShares(pencil, mode, minor);
  const after =
    shares &&
    depositAfter(pencil.now, {
      mode,
      asks: Object.fromEntries(pencil.bikes.map((b, i) => [b.rentalId, shares[i]])),
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onConfirm({
          mode,
          ...(shares
            ? { amounts: pencil.bikes.map((b, i) => ({ rentalId: b.rentalId, amount: shares[i] })) }
            : {}),
          key,
        });
      }}
    >
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t("choose")}</legend>
        {offered.map((m) => (
          <label key={m} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name="deposit-mode"
              value={m}
              checked={mode === m}
              onChange={() => setMode(m)}
            />
            {m === "bikes" && !pencil.ownOffered ? t("asSet") : t(m)}
          </label>
        ))}
      </fieldset>
      {mode === "own" && (
        <div className="mt-2 flex flex-col gap-2">
          <AmountField
            id="deposit-own-amount"
            label={tM("amount")}
            value={amount}
            onChange={setAmount}
            invalid={amount !== "" && !valid}
          />
          <p className="text-xs text-muted-foreground">{t("ownHint")}</p>
        </div>
      )}
      {shares && (
        <div className="mt-2 flex flex-col gap-2">
          {pencil.bikes.length > 1 && (
            <ul className="text-sm tabular-nums" data-testid="deposit-shares">
              {pencil.bikes.map((b, i) => (
                <li key={b.rentalId}>
                  {t("share", { product: b.name, amount: f.money(shares[i]) })}
                </li>
              ))}
            </ul>
          )}
          <DepositSentence testId="pencil-deposit" f={f} after={after} />
        </div>
      )}
      {mode === "none" && (
        <p className="mt-2 text-xs text-muted-foreground">{t("noneHint")}</p>
      )}
      {refusal && (
        <p
          role="alert"
          data-testid="pencil-refusal"
          className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          {refusalWords(t, refusal)}
        </p>
      )}
      <Footer pending={pending} onClose={onClose} confirm={t("save")} disabled={!valid} />
    </form>
  );
}

/**
 * The window itself: what it offers is read when it opens (`load`), and
 * `save` is set_order_deposit(). Saved: it closes and `onSaved` reads the
 * page again.
 */
export function DepositPencilDialog({
  open,
  currency,
  timeZone,
  load,
  save,
  onClose,
  onSaved,
}: {
  open: boolean;
  currency: string;
  timeZone: string;
  load: () => Promise<ActionResult<{ pencil: DepositPencil }>>;
  save: (chosen: DepositChosen) => Promise<ActionResult>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("OrderPage.depositRule.pencil");
  return (
    <OrderSheet open={open} onClose={onClose} title={t("title")}>
      {open && (
        <Loaded
          currency={currency}
          timeZone={timeZone}
          load={load}
          save={save}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </OrderSheet>
  );
}

function Loaded({
  currency,
  timeZone,
  load,
  save,
  onClose,
  onSaved,
}: Omit<Parameters<typeof DepositPencilDialog>[0], "open">) {
  const t = useTranslations("OrderPage.depositRule.pencil");
  const [pencil, setPencil] = useState<DepositPencil | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    let gone = false;
    load().then(
      (r) => {
        if (gone) return;
        if (r.ok) setPencil(r.pencil);
        else setRefusal(r.refusal.reason);
      },
      () => !gone && setRefusal("no_answer"),
    );
    return () => {
      gone = true;
    };
    // Read once, when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!pencil)
    return refusal ? (
      <p role="alert" className="text-sm text-destructive" data-testid="pencil-refusal">
        {refusalWords(t, refusal)}
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">{t("loading")}</p>
    );
  return (
    <DepositPencilForm
      pencil={pencil}
      refusal={refusal}
      currency={currency}
      timeZone={timeZone}
      pending={pending}
      onClose={onClose}
      onConfirm={(chosen) =>
        start(async () => {
          setRefusal(null);
          let answer: ActionResult;
          try {
            answer = await save(chosen);
          } catch {
            // No answer: the same key goes again with the next press.
            setRefusal("try_again");
            return;
          }
          if (answer.ok) {
            onSaved();
            onClose();
          } else setRefusal(answer.refusal.reason);
        })
      }
    />
  );
}
