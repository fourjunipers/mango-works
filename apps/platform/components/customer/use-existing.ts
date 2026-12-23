"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { checkExisting, findExisting } from "@/app/[tenant]/customers/actions";
import { sameContact, type CustomerRefusal, type ExistingCustomer } from "@/lib/customers";
import { answered } from "@/lib/no-answer";

type Typed = { full_name: string; phone: string; email: string };

/** How long Save waits for the check before it says to try again. */
const CHECK_WITHIN_MS = 10_000;

/**
 * How long the choices take no press after they appear, or after Save goes
 * to them: the second tap of a double tap would land on one.
 */
const SETTLE_MS = 500;

/**
 * Who may be the customer being typed already (New order's quick add, and
 * adding a customer): asked while typing, as a hint, and before Save. Only
 * the answer for what is typed now is given: a tap acts on that customer.
 */
export function useExisting(slug: string, typed: Typed | null) {
  const [found, setFound] = useState<{ asked: string; rows: ExistingCustomer[] } | null>(null);
  const [round, setRound] = useState(0);
  const [stopped, setStopped] = useState<object | null>(null);
  const [checking, setChecking] = useState(false);
  const [settled, setSettled] = useState<object | null>(null);
  const asked =
    typed && (typed.full_name.trim() || typed.phone.trim() || typed.email.trim())
      ? JSON.stringify([typed.full_name, typed.phone, typed.email])
      : null;
  // What is typed now, for a check that began earlier; none once the form is gone.
  const now = useRef<string | null>(null);
  // How often the form was closed or emptied: a check from before that is over.
  const closed = useRef(0);
  // Drops the check that runs while typing: Save asks for itself.
  const stopTyping = useRef(() => {});
  useEffect(() => {
    now.current = asked;
    if (asked === null) closed.current += 1;
    return () => {
      now.current = null;
    };
  }, [asked]);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    const timer = setTimeout(() => {
      void answered(() => findExisting(slug, typedIn(asked)), [] as ExistingCustomer[]).then(
        (rows) => live && setFound({ asked, rows }),
      );
    }, 400);
    const stop = () => {
      live = false;
      clearTimeout(timer);
    };
    stopTyping.current = stop;
    return stop;
  }, [slug, asked, round]);
  // Save pressed where a choice is needed: the keyboard and the screen go to it.
  useEffect(() => {
    const choices = stopped && document.getElementById("existing-customers");
    if (!choices) return;
    choices.focus({ preventScroll: true });
    choices.scrollIntoView({ block: "start" });
  }, [stopped]);
  const rows = asked !== null && found?.asked === asked ? found.rows : [];
  // What is on screen now; a new object each time it appears or Save goes to it.
  const shown = useMemo(() => ({ found, stopped, asked }), [found, stopped, asked]);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(shown), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return {
    rows,
    /** The choices just appeared: a press now was meant for something else. */
    settling: settled !== shown,
    /** The check before Save is on its way. */
    checking,
    /**
     * Before Save adds a customer: "save" when the phone and email are
     * nobody's; "choose" when the choices are on screen, now or already: only
     * "Add as a new customer" saves past them; "failed" when it isn't known (no answer, too long, or typed over
     * meanwhile); "gone" when the form was closed meanwhile. Not for inside
     * a transition: that stays pending as long as a hung request does, and
     * Save could not be pressed again.
     */
    beforeSave: async (): Promise<"save" | "choose" | "failed" | "gone"> => {
      if (!asked || !typed || !(typed.phone.trim() || typed.email.trim())) return "save";
      stopTyping.current();
      if (rows.some(sameContact)) {
        setStopped({});
        return "choose";
      }
      const before = closed.current;
      setChecking(true);
      const answer = await answered<{ ok: true; rows: ExistingCustomer[] } | CustomerRefusal>(
        () => checkExisting(slug, typedIn(asked)),
        { ok: false, reason: "no_answer" },
        CHECK_WITHIN_MS,
      );
      setChecking(false);
      if (now.current === null || closed.current !== before) return "gone";
      if (!answer.ok || now.current !== asked) return "failed";
      setFound({ asked, rows: answer.rows });
      if (!answer.rows.some(sameContact)) return "save";
      setStopped({});
      return "choose";
    },
    /** Asks again: one of them was changed meanwhile. */
    again: () => setRound((n) => n + 1),
  };
}

function typedIn(asked: string): Typed {
  const [full_name, phone, email] = JSON.parse(asked) as string[];
  return { full_name, phone, email };
}
